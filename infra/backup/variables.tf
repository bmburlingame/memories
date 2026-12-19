variable "project_name" {
  description = "Resource prefix for Photo Vault."
  type        = string
  default     = "photovault"
}

variable "environment" {
  description = "Deployment environment label."
  type        = string
  default     = "prod"
}

variable "aws_region" {
  description = "Backup bucket region. Kept separate so this root can later move to a second AWS account."
  type        = string
  default     = "us-west-2"
}

variable "aws_account_id" {
  description = "AWS account ID that owns the backup bucket. Used in names and policies."
  type        = string
}

variable "source_account_id" {
  description = "Account ID of the originals bucket. Same as aws_account_id until backup moves accounts."
  type        = string
}

variable "originals_bucket_arn" {
  description = "ARN of the originals bucket that replicates into this backup bucket. May be a planned ARN before the app stack exists."
  type        = string
}

variable "break_glass_role_name" {
  description = "IAM role allowed to delete backup object versions. MFA is required to assume it."
  type        = string
  default     = "photovault-break-glass"
}

variable "object_lock_retention_days" {
  description = "Default governance-mode retention for backup objects."
  type        = number
  default     = 365
}
