resource "aws_cloudwatch_log_group" "api" {
  name              = "/aws/lambda/${var.project_name}-api"
  retention_in_days = 30
}

resource "aws_lambda_function" "api" {
  function_name    = "${var.project_name}-api"
  role             = aws_iam_role.api.arn
  handler          = "index.handler"
  runtime          = "nodejs22.x"
  filename         = var.api_lambda_zip
  source_code_hash = fileexists(var.api_lambda_zip) ? filebase64sha256(var.api_lambda_zip) : null
  timeout          = 29
  memory_size      = 512

  environment {
    variables = {
      TABLE_NAME                 = aws_dynamodb_table.vault.name
      ORIGINALS_BUCKET           = aws_s3_bucket.originals.bucket
      DERIVED_BUCKET             = aws_s3_bucket.derived.bucket
      BACKUP_BUCKET              = var.backup_bucket_name
      CLOUDFRONT_DOMAIN          = var.cookie_domain
      CLOUDFRONT_KEY_PAIR_ID     = aws_cloudfront_public_key.media.id
      CLOUDFRONT_PRIVATE_KEY_ARN = aws_secretsmanager_secret.cloudfront_signing_key.arn
      COOKIE_DOMAIN              = var.cookie_domain
      FACE_COLLECTION            = aws_rekognition_collection.faces.collection_id
    }
  }

  depends_on = [aws_cloudwatch_log_group.api]
}

resource "aws_apigatewayv2_api" "http" {
  name          = "${var.project_name}-http"
  protocol_type = "HTTP"

  cors_configuration {
    allow_credentials = true
    allow_headers     = ["authorization", "content-type", "x-google-access-token"]
    allow_methods     = ["GET", "POST", "OPTIONS"]
    allow_origins     = var.cors_origins
    expose_headers    = ["set-cookie"]
    max_age           = 300
  }
}

resource "aws_apigatewayv2_authorizer" "cognito" {
  api_id           = aws_apigatewayv2_api.http.id
  authorizer_type  = "JWT"
  identity_sources = ["$request.header.Authorization"]
  name             = "cognito"

  jwt_configuration {
    audience = [aws_cognito_user_pool_client.web.id]
    issuer   = "https://cognito-idp.${var.aws_region}.amazonaws.com/${aws_cognito_user_pool.vault.id}"
  }
}

resource "aws_apigatewayv2_integration" "api" {
  api_id                 = aws_apigatewayv2_api.http.id
  integration_type       = "AWS_PROXY"
  integration_uri        = aws_lambda_function.api.invoke_arn
  payload_format_version = "2.0"
}

resource "aws_apigatewayv2_route" "health" {
  api_id    = aws_apigatewayv2_api.http.id
  route_key = "GET /api/health"
  target    = "integrations/${aws_apigatewayv2_integration.api.id}"
}

resource "aws_apigatewayv2_route" "authed" {
  for_each = toset([
    "POST /api/uploads/check-hash",
    "POST /api/uploads",
    "POST /api/uploads/{id}/complete",
    "POST /api/uploads/{id}/parts",
    "POST /api/uploads/{id}/abort",
    "GET /api/assets",
    "GET /api/assets/{id}",
    "GET /api/assets/{id}/duplicates",
    "POST /api/assets/{id}/delete",
    "POST /api/assets/{id}/restore",
    "POST /api/assets/{id}/purge",
    "POST /api/assets/{id}/favorite",
    "POST /api/assets/{id}/folder",
    "GET /api/folders",
    "POST /api/folders",
    "GET /api/devices/{id}/uploads",
    "GET /api/people",
    "POST /api/people/{id}",
    "POST /api/faces/{id}/person",
    "GET /api/trash",
    "POST /api/session/media-cookies",
    "POST /api/session/logout",
    "POST /api/google-photos/media",
  ])

  api_id             = aws_apigatewayv2_api.http.id
  route_key          = each.value
  target             = "integrations/${aws_apigatewayv2_integration.api.id}"
  authorization_type = "JWT"
  authorizer_id      = aws_apigatewayv2_authorizer.cognito.id
}

resource "aws_apigatewayv2_stage" "default" {
  api_id      = aws_apigatewayv2_api.http.id
  name        = "$default"
  auto_deploy = true
}

resource "aws_lambda_permission" "api" {
  statement_id  = "AllowHttpApi"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.api.function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.http.execution_arn}/*/*"
}
