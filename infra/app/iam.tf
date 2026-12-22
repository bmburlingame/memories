# Break-glass is the only principal allowed to delete backup versions.
# App MFA is off; this AWS role still requires MFA.
data "aws_iam_policy_document" "break_glass_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "AWS"
      identifiers = ["arn:aws:iam::${var.aws_account_id}:root"]
    }
    condition {
      test     = "Bool"
      variable = "aws:MultiFactorAuthPresent"
      values   = ["true"]
    }
  }
}

resource "aws_iam_role" "break_glass" {
  name                 = var.break_glass_role_name
  assume_role_policy   = data.aws_iam_policy_document.break_glass_assume.json
  max_session_duration = 3600
}

data "aws_iam_policy_document" "break_glass" {
  statement {
    sid = "BreakGlassOriginalsAndBackup"
    actions = [
      "s3:GetObject",
      "s3:GetObjectVersion",
      "s3:DeleteObject",
      "s3:DeleteObjectVersion",
      "s3:BypassGovernanceRetention",
      "s3:ListBucket",
      "s3:ListBucketVersions",
    ]
    resources = [
      aws_s3_bucket.originals.arn,
      "${aws_s3_bucket.originals.arn}/*",
      var.backup_bucket_arn,
      "${var.backup_bucket_arn}/*",
    ]
  }
}

resource "aws_iam_role_policy" "break_glass" {
  name   = "break-glass"
  role   = aws_iam_role.break_glass.id
  policy = data.aws_iam_policy_document.break_glass.json
}

# API role: multipart write/read originals. It can erase object versions for "Delete forever" in Trash,
# but has no access to the backup bucket.
data "aws_iam_policy_document" "lambda_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["lambda.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "api" {
  name               = "${var.project_name}-api"
  assume_role_policy = data.aws_iam_policy_document.lambda_assume.json
}

data "aws_iam_policy_document" "api" {
  statement {
    sid = "Logs"
    actions = [
      "logs:CreateLogGroup",
      "logs:CreateLogStream",
      "logs:PutLogEvents",
    ]
    resources = ["arn:aws:logs:${var.aws_region}:${var.aws_account_id}:*"]
  }

  statement {
    sid = "OriginalsReadWriteMultipart"
    actions = [
      "s3:GetObject",
      "s3:GetObjectVersion",
      "s3:PutObject",
      "s3:AbortMultipartUpload",
      "s3:ListMultipartUploadParts",
      "s3:ListBucketMultipartUploads",
    ]
    resources = [
      aws_s3_bucket.originals.arn,
      "${aws_s3_bucket.originals.arn}/originals/*",
    ]
  }

  statement {
    sid       = "CreateMultipart"
    actions   = ["s3:PutObject"]
    resources = ["${aws_s3_bucket.originals.arn}/originals/*"]
  }

  statement {
    sid = "DerivedRead"
    actions = [
      "s3:GetObject",
      "s3:GetObjectVersion",
    ]
    resources = ["${aws_s3_bucket.derived.arn}/derived/*"]
  }

  statement {
    sid = "Table"
    actions = [
      "dynamodb:GetItem",
      "dynamodb:PutItem",
      "dynamodb:UpdateItem",
      "dynamodb:DeleteItem",
      "dynamodb:Query",
      "dynamodb:BatchWriteItem",
      "dynamodb:TransactWriteItems",
      "dynamodb:ConditionCheckItem",
    ]
    resources = [
      aws_dynamodb_table.vault.arn,
      "${aws_dynamodb_table.vault.arn}/index/*",
    ]
  }

  statement {
    sid     = "PurgeTrashedMedia"
    actions = ["s3:DeleteObjectVersion"]
    resources = [
      "${aws_s3_bucket.originals.arn}/originals/*",
      "${aws_s3_bucket.derived.arn}/derived/*",
    ]
  }

  statement {
    sid     = "FindVersionsToPurge"
    actions = ["s3:ListBucketVersions"]
    resources = [
      aws_s3_bucket.originals.arn,
      aws_s3_bucket.derived.arn,
    ]
  }

  statement {
    sid       = "PurgeFaceSignatures"
    actions   = ["rekognition:DeleteFaces"]
    resources = [aws_rekognition_collection.faces.arn]
  }

  statement {
    sid       = "MediaCookieKey"
    actions   = ["secretsmanager:GetSecretValue"]
    resources = [aws_secretsmanager_secret.cloudfront_signing_key.arn]
  }
}

resource "aws_iam_role_policy" "api" {
  name   = "api"
  role   = aws_iam_role.api.id
  policy = data.aws_iam_policy_document.api.json
}

# Processing role: read originals, write derived, start MediaConvert. No original deletes.
resource "aws_iam_role" "processing" {
  name               = "${var.project_name}-processing"
  assume_role_policy = data.aws_iam_policy_document.lambda_assume.json
}

data "aws_iam_policy_document" "processing" {
  statement {
    sid = "Logs"
    actions = [
      "logs:CreateLogGroup",
      "logs:CreateLogStream",
      "logs:PutLogEvents",
    ]
    resources = ["arn:aws:logs:${var.aws_region}:${var.aws_account_id}:*"]
  }

  statement {
    sid = "OriginalsRead"
    actions = [
      "s3:GetObject",
      "s3:GetObjectVersion",
      "s3:HeadObject",
    ]
    resources = ["${aws_s3_bucket.originals.arn}/originals/*"]
  }

  statement {
    sid = "DerivedReadWriteDelete"
    actions = [
      "s3:GetObject",
      "s3:PutObject",
      "s3:DeleteObject",
      "s3:DeleteObjectVersion",
    ]
    resources = ["${aws_s3_bucket.derived.arn}/derived/*"]
  }

  statement {
    sid = "BackupHead"
    actions = [
      "s3:GetObject",
      "s3:GetObjectVersion",
      "s3:HeadObject",
    ]
    resources = ["${var.backup_bucket_arn}/originals/*"]
  }

  statement {
    sid = "Table"
    actions = [
      "dynamodb:GetItem",
      "dynamodb:PutItem",
      "dynamodb:UpdateItem",
      "dynamodb:Query",
      "dynamodb:TransactWriteItems",
    ]
    resources = [
      aws_dynamodb_table.vault.arn,
      "${aws_dynamodb_table.vault.arn}/index/*",
    ]
  }

  statement {
    sid = "MediaConvert"
    actions = [
      "mediaconvert:CreateJob",
      "mediaconvert:GetJob",
      "mediaconvert:DescribeEndpoints",
    ]
    resources = ["*"]
  }

  statement {
    sid = "RekognitionScan"
    actions = [
      "rekognition:DetectLabels",
      "rekognition:DetectText",
    ]
    resources = ["*"]
  }

  statement {
    sid = "RekognitionFaces"
    actions = [
      "rekognition:IndexFaces",
      "rekognition:SearchFaces",
    ]
    resources = [aws_rekognition_collection.faces.arn]
  }

  statement {
    sid       = "PassMediaConvertRole"
    actions   = ["iam:PassRole"]
    resources = [aws_iam_role.mediaconvert.arn]
  }
}

resource "aws_iam_role_policy" "processing" {
  name   = "processing"
  role   = aws_iam_role.processing.id
  policy = data.aws_iam_policy_document.processing.json
}

data "aws_iam_policy_document" "mediaconvert_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["mediaconvert.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "mediaconvert" {
  name               = "${var.project_name}-mediaconvert"
  assume_role_policy = data.aws_iam_policy_document.mediaconvert_assume.json
}

data "aws_iam_policy_document" "mediaconvert" {
  statement {
    sid       = "ReadOriginals"
    actions   = ["s3:GetObject"]
    resources = ["${aws_s3_bucket.originals.arn}/originals/*"]
  }

  statement {
    sid = "WriteDerived"
    actions = [
      "s3:PutObject",
      "s3:GetObject",
    ]
    resources = ["${aws_s3_bucket.derived.arn}/derived/*"]
  }
}

resource "aws_iam_role_policy" "mediaconvert" {
  name   = "mediaconvert"
  role   = aws_iam_role.mediaconvert.id
  policy = data.aws_iam_policy_document.mediaconvert.json
}

data "aws_iam_policy_document" "sfn_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["states.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "sfn" {
  name               = "${var.project_name}-sfn"
  assume_role_policy = data.aws_iam_policy_document.sfn_assume.json
}

data "aws_iam_policy_document" "sfn" {
  statement {
    sid = "InvokeProcessing"
    actions = [
      "lambda:InvokeFunction",
    ]
    resources = [aws_lambda_function.processing.arn]
  }
}

resource "aws_iam_role_policy" "sfn" {
  name   = "sfn"
  role   = aws_iam_role.sfn.id
  policy = data.aws_iam_policy_document.sfn.json
}

data "aws_iam_policy_document" "events_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["events.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "events" {
  name               = "${var.project_name}-events"
  assume_role_policy = data.aws_iam_policy_document.events_assume.json
}

resource "aws_iam_role_policy" "events" {
  name = "start-sfn"
  role = aws_iam_role.events.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["states:StartExecution"]
      Resource = aws_sfn_state_machine.processing.arn
    }]
  })
}
