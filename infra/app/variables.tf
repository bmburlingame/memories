variable "project_name" {
  type    = string
  default = "photovault"
}

variable "environment" {
  type    = string
  default = "prod"
}

variable "aws_region" {
  type    = string
  default = "us-east-1"
}

variable "backup_region" {
  type    = string
  default = "us-west-2"
}

variable "aws_account_id" {
  description = "AWS account ID used in bucket names and policy ARNs."
  type        = string
}

variable "backup_bucket_name" {
  description = "Backup bucket name from the backup Terraform root."
  type        = string
}

variable "backup_bucket_arn" {
  description = "Backup bucket ARN from the backup Terraform root."
  type        = string
}

variable "api_lambda_zip" {
  description = "Path to the built API Lambda zip. Placeholder is fine for validate."
  type        = string
  default     = "../../dist-lambda/api.zip"
}

variable "processing_image_uri" {
  description = "ECR image URI for the processing Lambda container. Placeholder is fine until an image is pushed."
  type        = string
  default     = "public.ecr.aws/lambda/nodejs:22"
}

variable "cloudfront_price_class" {
  type    = string
  default = "PriceClass_100"
}

variable "break_glass_role_name" {
  type    = string
  default = "photovault-break-glass"
}

variable "enable_enrich" {
  description = "Scan uploaded photos and videos and store labels, objects, text, and faces."
  type        = bool
  default     = true
}

variable "cors_origins" {
  description = "Browser origins allowed to PUT multipart parts to the originals bucket."
  type        = list(string)
  default     = ["http://localhost:5173"]
}

variable "cookie_domain" {
  description = "CloudFront domain used when issuing media cookies. Empty until the distribution exists."
  type        = string
  default     = ""
}
