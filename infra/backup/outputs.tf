output "backup_bucket_name" {
  description = "Backup bucket name in the second region."
  value       = aws_s3_bucket.backup.bucket
}

output "backup_bucket_arn" {
  description = "Backup bucket ARN."
  value       = aws_s3_bucket.backup.arn
}

output "backup_bucket_region" {
  description = "Backup bucket region."
  value       = var.aws_region
}

output "break_glass_role_arn" {
  description = "Planned break-glass role ARN referenced by the backup bucket policy."
  value       = local.break_glass_role_arn
}
