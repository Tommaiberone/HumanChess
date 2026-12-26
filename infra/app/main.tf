# Live web app on AWS Lambda, within the always-free tier: two functions from one zip
# package (scripts/build_lambda.py) and a DynamoDB table with provisioned capacity.
# - api: FastAPI behind a public function URL with a sign-in page; serves the frontend,
#   reads Chess.com, and hands every analysis to the worker with an async invoke;
# - worker: Stockfish (fetched from its GitHub release on a cold start) and Maia-3 on
#   numpy (weights in two layers), one job per invocation, progress in the table.
# No ECR, S3 or API Gateway: past the first year none of them has a free tier.

locals {
  prefix         = "smartchess"
  worker_timeout = 900 # seconds: the Lambda maximum, a long game takes a few minutes
  password       = var.app_password != "" ? var.app_password : random_password.app.result
  build          = var.build_dir != "" ? var.build_dir : "${path.module}/../../build/lambda"
}

resource "random_password" "app" {
  length  = 20
  special = false # typed once on a phone
}

# -- data -----------------------------------------------------------------------

# Games, reviews and jobs, one item per document (see smartchess.web.store.DynamoStore).
# The free tier covers 25 RCU and 25 WCU of provisioned capacity per account, not
# on-demand requests; the other tables in this account are all on-demand.
resource "aws_dynamodb_table" "data" {
  name           = local.prefix
  billing_mode   = "PROVISIONED"
  read_capacity  = var.read_capacity
  write_capacity = var.write_capacity
  hash_key       = "pk"
  range_key      = "sk"

  attribute {
    name = "pk"
    type = "S"
  }

  attribute {
    name = "sk"
    type = "S"
  }

  ttl {
    attribute_name = "expires" # jobs, a week after their last update
    enabled        = true
  }
}

# -- package --------------------------------------------------------------------

resource "aws_lambda_layer_version" "deps" {
  layer_name               = "${local.prefix}-deps"
  filename                 = "${local.build}/deps.zip"
  source_code_hash         = filebase64sha256("${local.build}/deps.zip")
  compatible_runtimes      = ["python3.12"]
  compatible_architectures = ["x86_64"]
}

resource "aws_lambda_layer_version" "maia" {
  for_each                 = toset(["1", "2"])
  layer_name               = "${local.prefix}-maia-${each.key}"
  filename                 = "${local.build}/maia-${each.key}.zip"
  source_code_hash         = filebase64sha256("${local.build}/maia-${each.key}.zip")
  compatible_runtimes      = ["python3.12"]
  compatible_architectures = ["x86_64"]
}

# -- IAM ------------------------------------------------------------------------

data "aws_iam_policy_document" "assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["lambda.amazonaws.com"]
    }
  }
}

data "aws_iam_policy_document" "worker" {
  statement {
    actions   = ["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:BatchGetItem", "dynamodb:Query"]
    resources = [aws_dynamodb_table.data.arn]
  }
}

data "aws_iam_policy_document" "api" {
  source_policy_documents = [data.aws_iam_policy_document.worker.json]
  statement {
    actions   = ["lambda:InvokeFunction"]
    resources = [aws_lambda_function.worker.arn]
  }
}

resource "aws_iam_role" "worker" {
  name               = "${local.prefix}-worker"
  assume_role_policy = data.aws_iam_policy_document.assume.json
}

# The explanation proxy only bumps its rate-limit counters.
data "aws_iam_policy_document" "llm" {
  statement {
    actions   = ["dynamodb:UpdateItem"]
    resources = [aws_dynamodb_table.data.arn]
  }
}

resource "aws_iam_role" "llm" {
  name               = "${local.prefix}-llm"
  assume_role_policy = data.aws_iam_policy_document.assume.json
}

resource "aws_iam_role_policy" "llm" {
  role   = aws_iam_role.llm.id
  policy = data.aws_iam_policy_document.llm.json
}

resource "aws_iam_role" "api" {
  name               = "${local.prefix}-api"
  assume_role_policy = data.aws_iam_policy_document.assume.json
}

resource "aws_iam_role_policy" "worker" {
  role   = aws_iam_role.worker.id
  policy = data.aws_iam_policy_document.worker.json
}

resource "aws_iam_role_policy" "api" {
  role   = aws_iam_role.api.id
  policy = data.aws_iam_policy_document.api.json
}

resource "aws_iam_role_policy_attachment" "logs" {
  for_each   = { worker = aws_iam_role.worker.name, api = aws_iam_role.api.name, llm = aws_iam_role.llm.name, stats = aws_iam_role.stats.name }
  role       = each.value
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"
}

resource "aws_cloudwatch_log_group" "fn" {
  for_each          = toset(["worker", "api", "llm", "stats"])
  name              = "/aws/lambda/${local.prefix}-${each.key}"
  retention_in_days = 14
}

# -- functions ------------------------------------------------------------------

resource "aws_lambda_function" "worker" {
  function_name                  = "${local.prefix}-worker"
  role                           = aws_iam_role.worker.arn
  runtime                        = "python3.12"
  handler                        = "smartchess.web.aws.worker"
  filename                       = "${local.build}/app.zip"
  source_code_hash               = filebase64sha256("${local.build}/app.zip")
  layers                         = concat([aws_lambda_layer_version.deps.arn], [for k in ["1", "2"] : aws_lambda_layer_version.maia[k].arn])
  architectures                  = ["x86_64"]
  memory_size                    = var.worker_memory
  timeout                        = local.worker_timeout
  reserved_concurrent_executions = var.max_analyses

  environment {
    variables = {
      SMARTCHESS_TABLE        = aws_dynamodb_table.data.name
      SMARTCHESS_MAIA_WEIGHTS = "/opt/maia"
      GROQ_API_KEY            = var.groq_api_key
    }
  }

  depends_on = [aws_cloudwatch_log_group.fn, aws_iam_role_policy_attachment.logs]
}

resource "aws_lambda_function_event_invoke_config" "worker" {
  function_name                = aws_lambda_function.worker.function_name
  maximum_retry_attempts       = 0    # a failed job is reported to the UI, never rerun
  maximum_event_age_in_seconds = 3600 # how long a throttled job may wait for a free worker
}

resource "aws_lambda_function" "api" {
  function_name    = "${local.prefix}-api"
  role             = aws_iam_role.api.arn
  runtime          = "python3.12"
  handler          = "smartchess.web.aws.api"
  filename         = "${local.build}/app.zip"
  source_code_hash = filebase64sha256("${local.build}/app.zip")
  layers           = [aws_lambda_layer_version.deps.arn]
  architectures    = ["x86_64"]
  memory_size      = 1024
  timeout          = 30

  environment {
    variables = {
      SMARTCHESS_TABLE          = aws_dynamodb_table.data.name
      SMARTCHESS_WORKER         = aws_lambda_function.worker.function_name
      SMARTCHESS_WORKER_TIMEOUT = local.worker_timeout
      SMARTCHESS_USER           = var.username
      SMARTCHESS_PASSWORD       = local.password
    }
  }

  depends_on = [aws_cloudwatch_log_group.fn, aws_iam_role_policy_attachment.logs]
}

# Public URL; the app shows its own sign-in page. Since October 2025 an auth-type NONE
# URL needs both permissions below, or every request gets a 403. They live in the
# function's resource policy: if a change ever replaces the function under the same
# name (as the switch from image to zip did), apply once more to put them back.
resource "aws_lambda_function_url" "api" {
  function_name      = aws_lambda_function.api.function_name
  authorization_type = "NONE"
}

resource "aws_lambda_permission" "url" {
  statement_id           = "FunctionUrlAllowPublicAccess"
  action                 = "lambda:InvokeFunctionUrl"
  function_name          = aws_lambda_function.api.function_name
  principal              = "*"
  function_url_auth_type = "NONE"
}

resource "aws_lambda_permission" "url_invoke" {
  statement_id             = "FunctionUrlAllowInvokeAction"
  action                   = "lambda:InvokeFunction"
  function_name            = aws_lambda_function.api.function_name
  principal                = "*"
  invoked_via_function_url = true
}

# -- explanation proxy for the public site -----------------------------------------
# The public site runs in the visitor's browser and cannot hold the Groq key: this function
# does (src/smartchess/web/llm_lambda.py). Free tier: Lambda requests, a function URL and a
# few DynamoDB counter writes. No reserved concurrency: the account's quota is small and the
# daily counter is the cap.

resource "random_password" "llm_salt" {
  length  = 32
  special = false
}

resource "aws_lambda_function" "llm" {
  function_name    = "${local.prefix}-llm"
  role             = aws_iam_role.llm.arn
  runtime          = "python3.12"
  handler          = "smartchess.web.llm_lambda.handler"
  filename         = "${local.build}/app.zip"
  source_code_hash = filebase64sha256("${local.build}/app.zip")
  layers           = [aws_lambda_layer_version.deps.arn]
  architectures    = ["x86_64"]
  memory_size      = 256
  timeout          = 30

  environment {
    variables = {
      SMARTCHESS_TABLE = aws_dynamodb_table.data.name
      GROQ_API_KEY     = var.groq_api_key
      ALLOWED_ORIGINS  = join(",", var.site_origins)
      LLM_SALT         = random_password.llm_salt.result
      LLM_PER_IP_HOUR  = var.llm_per_ip_hour
      LLM_PER_DAY      = var.llm_per_day
    }
  }

  depends_on = [aws_cloudwatch_log_group.fn, aws_iam_role_policy_attachment.logs]
}

resource "aws_lambda_function_url" "llm" {
  function_name      = aws_lambda_function.llm.function_name
  authorization_type = "NONE"

  cors {
    allow_origins = var.site_origins
    allow_methods = ["POST"]
    allow_headers = ["content-type"]
    max_age       = 3600
  }
}

resource "aws_lambda_permission" "llm_url" {
  statement_id           = "FunctionUrlAllowPublicAccess"
  action                 = "lambda:InvokeFunctionUrl"
  function_name          = aws_lambda_function.llm.function_name
  principal              = "*"
  function_url_auth_type = "NONE"
}

resource "aws_lambda_permission" "llm_invoke" {
  statement_id             = "FunctionUrlAllowInvokeAction"
  action                   = "lambda:InvokeFunction"
  function_name            = aws_lambda_function.llm.function_name
  principal                = "*"
  invoked_via_function_url = true
}

# -- anonymous counters for the public site ------------------------------------------
# src/smartchess/web/stats_lambda.py adds counters from a closed list to the day's totals
# and keeps "seen today" markers for 48 hours (TTL). Free tier: Lambda requests, a function
# URL and a few DynamoDB writes; boto3 comes with the runtime, so no layer.

resource "random_password" "stats_salt" {
  length  = 32
  special = false
}

data "aws_iam_policy_document" "stats" {
  statement {
    actions   = ["dynamodb:UpdateItem", "dynamodb:PutItem"]
    resources = [aws_dynamodb_table.data.arn]
  }
}

resource "aws_iam_role" "stats" {
  name               = "${local.prefix}-stats"
  assume_role_policy = data.aws_iam_policy_document.assume.json
}

resource "aws_iam_role_policy" "stats" {
  role   = aws_iam_role.stats.id
  policy = data.aws_iam_policy_document.stats.json
}

resource "aws_lambda_function" "stats" {
  function_name    = "${local.prefix}-stats"
  role             = aws_iam_role.stats.arn
  runtime          = "python3.12"
  handler          = "smartchess.web.stats_lambda.handler"
  filename         = "${local.build}/app.zip"
  source_code_hash = filebase64sha256("${local.build}/app.zip")
  architectures    = ["x86_64"]
  memory_size      = 128
  timeout          = 10

  environment {
    variables = {
      SMARTCHESS_TABLE = aws_dynamodb_table.data.name
      ALLOWED_ORIGINS  = join(",", concat(var.site_origins, keys(var.stats_sites)))
      STATS_SITES      = join(",", [for origin, name in var.stats_sites : "${origin}=${name}"])
      STATS_SALT       = random_password.stats_salt.result
      STATS_CAMPAIGNS  = var.stats_campaigns
    }
  }

  depends_on = [aws_cloudwatch_log_group.fn, aws_iam_role_policy_attachment.logs]
}

resource "aws_lambda_function_url" "stats" {
  function_name      = aws_lambda_function.stats.function_name
  authorization_type = "NONE"

  cors {
    allow_origins = concat(var.site_origins, keys(var.stats_sites))
    allow_methods = ["POST"]
    allow_headers = ["content-type"]
    max_age       = 3600
  }
}

resource "aws_lambda_permission" "stats_url" {
  statement_id           = "FunctionUrlAllowPublicAccess"
  action                 = "lambda:InvokeFunctionUrl"
  function_name          = aws_lambda_function.stats.function_name
  principal              = "*"
  function_url_auth_type = "NONE"
}

resource "aws_lambda_permission" "stats_invoke" {
  statement_id             = "FunctionUrlAllowInvokeAction"
  action                   = "lambda:InvokeFunction"
  function_name            = aws_lambda_function.stats.function_name
  principal                = "*"
  invoked_via_function_url = true
}
