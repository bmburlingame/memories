output "cloudfront_url" {
  value = "https://${aws_cloudfront_distribution.web.domain_name}"
}

output "cloudfront_distribution_id" {
  value = aws_cloudfront_distribution.web.id
}

output "api_endpoint" {
  value = aws_apigatewayv2_api.http.api_endpoint
}

output "cognito_user_pool_id" {
  value = aws_cognito_user_pool.vault.id
}

output "cognito_client_id" {
  value = aws_cognito_user_pool_client.web.id
}

output "cognito_region" {
  value = var.aws_region
}

output "originals_bucket" {
  value = aws_s3_bucket.originals.bucket
}

output "derived_bucket" {
  value = aws_s3_bucket.derived.bucket
}

output "site_bucket" {
  value = aws_s3_bucket.site.bucket
}

output "table_name" {
  value = aws_dynamodb_table.vault.name
}

output "break_glass_role_arn" {
  value = aws_iam_role.break_glass.arn
}

output "api_role_arn" {
  value = aws_iam_role.api.arn
}

output "processing_role_arn" {
  value = aws_iam_role.processing.arn
}

output "frontend_config" {
  description = "Values the PWA needs after deploy."
  value = {
    apiBaseUrl     = "/api"
    region         = var.aws_region
    userPoolId     = aws_cognito_user_pool.vault.id
    userPoolClient = aws_cognito_user_pool_client.web.id
    cloudFrontUrl  = "https://${aws_cloudfront_distribution.web.domain_name}"
  }
}
