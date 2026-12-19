terraform {
  required_version = ">= 1.5.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.0"
    }
  }

  # Remote state is documented, not created by this repo until apply is approved.
  # After bootstrapping a dedicated state bucket, uncomment and run terraform init.
  #
  # backend "s3" {
  #   bucket         = "photovault-tfstate-ACCOUNT-us-east-1"
  #   key            = "photovault/backup/terraform.tfstate"
  #   region         = "us-east-1"
  #   encrypt        = true
  #   dynamodb_table = "photovault-tflock"
  # }
}

provider "aws" {
  region = var.aws_region

  default_tags {
    tags = {
      Project     = var.project_name
      Environment = var.environment
      ManagedBy   = "terraform"
      Stack       = "backup"
    }
  }
}
