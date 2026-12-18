# Publishing from GitHub Actions without stored keys: .github/workflows/deploy.yml, main only.
# It may add or replace files of the site and refresh the cache, nothing else.

# One per account, created by another project.
data "aws_iam_openid_connect_provider" "github" {
  url = "https://token.actions.githubusercontent.com"
}

resource "aws_iam_role" "publisher" {
  name        = "humanchess-publisher"
  description = "Publishes the static site from deploy.yml on main"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Federated = data.aws_iam_openid_connect_provider.github.arn }
      Action    = "sts:AssumeRoleWithWebIdentity"
      Condition = {
        StringEquals = {
          "token.actions.githubusercontent.com:aud" = "sts.amazonaws.com"
          # GitHub adds the numeric ids: gh api repos/<repo>/actions/oidc/customization/sub
          "token.actions.githubusercontent.com:sub" = "repo:Tommaiberone@63811597/HumanChess@1424347114:ref:refs/heads/main"
        }
      }
    }]
  })
}

resource "aws_iam_role_policy" "publisher" {
  name = "site"
  role = aws_iam_role.publisher.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      { Effect = "Allow", Action = "s3:PutObject", Resource = "${aws_s3_bucket.site.arn}/*" },
      # the engines and the model come from scripts/deploy.sh only
      { Effect = "Deny", Action = "s3:PutObject", Resource = [for d in ["models", "ort", "stockfish"] : "${aws_s3_bucket.site.arn}/static/dist/${d}/*"] },
      { Effect = "Allow", Action = "cloudfront:CreateInvalidation", Resource = aws_cloudfront_distribution.site.arn },
    ]
  })
}

output "publisher_role" {
  value = aws_iam_role.publisher.arn
}
