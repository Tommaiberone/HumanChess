terraform {
  required_version = ">= 1.10" # native S3 state locking (use_lockfile)

  required_providers {
    aws    = { source = "hashicorp/aws", version = "~> 6.0" }
    random = { source = "hashicorp/random", version = "~> 3.7" }
  }

  # Same personal-account state bucket as job-radar, under its own key.
  backend "s3" {
    bucket       = "job-radar-tfstate-586250839220"
    key          = "smartchess.tfstate"
    region       = "eu-west-1"
    profile      = "job-radar"
    use_lockfile = true
  }
}

provider "aws" {
  region  = var.region
  profile = var.aws_profile

  default_tags {
    tags = { project = "smartchess", managed-by = "terraform" }
  }
}

# CloudFront only takes certificates from us-east-1.
provider "aws" {
  alias   = "us_east_1"
  region  = "us-east-1"
  profile = var.aws_profile

  default_tags {
    tags = { project = "smartchess", managed-by = "terraform" }
  }
}
