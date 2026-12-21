resource "aws_cloudwatch_log_group" "processing" {
  name              = "/aws/lambda/${var.project_name}-processing"
  retention_in_days = 30
}

# Face signatures used to recognize the same individual across photos. No images are stored here.
resource "aws_rekognition_collection" "faces" {
  collection_id = "${var.project_name}-faces"
}

resource "aws_lambda_function" "processing" {
  function_name = "${var.project_name}-processing"
  role          = aws_iam_role.processing.arn
  package_type  = "Image"
  image_uri     = var.processing_image_uri
  timeout       = 300
  memory_size   = 2048

  environment {
    variables = {
      TABLE_NAME        = aws_dynamodb_table.vault.name
      ORIGINALS_BUCKET  = aws_s3_bucket.originals.bucket
      DERIVED_BUCKET    = aws_s3_bucket.derived.bucket
      BACKUP_BUCKET     = var.backup_bucket_name
      BACKUP_REGION     = var.backup_region
      MEDIACONVERT_ROLE = aws_iam_role.mediaconvert.arn
      ENABLE_ENRICH     = var.enable_enrich ? "true" : "false"
      SCAN_MODE         = "aws"
      FACE_COLLECTION   = aws_rekognition_collection.faces.collection_id
    }
  }

  depends_on = [aws_cloudwatch_log_group.processing]
}

resource "aws_sfn_state_machine" "processing" {
  name     = "${var.project_name}-processing"
  role_arn = aws_iam_role.sfn.arn
  definition = jsonencode({
    Comment = "Idempotent Photo Vault processing. Enrich scans labels, objects, and text."
    StartAt = "MarkProcessing"
    States = {
      MarkProcessing = {
        Type     = "Task"
        Resource = aws_lambda_function.processing.arn
        Parameters = {
          "step"     = "mark_processing"
          "bucket.$" = "$.detail.bucket.name"
          "key.$"    = "$.detail.object.key"
        }
        Next = "ExtractMetadata"
        Retry = [{
          ErrorEquals     = ["States.ALL"]
          IntervalSeconds = 2
          MaxAttempts     = 3
          BackoffRate     = 2
        }]
        Catch = [{
          ErrorEquals = ["States.ALL"]
          Next        = "MarkNeedsAttention"
          ResultPath  = "$.error"
        }]
      }
      ExtractMetadata = {
        Type     = "Task"
        Resource = aws_lambda_function.processing.arn
        Parameters = {
          "step"      = "extract_metadata"
          "assetId.$" = "$.assetId"
        }
        Next = "ChooseMedia"
        Retry = [{
          ErrorEquals     = ["States.ALL"]
          IntervalSeconds = 2
          MaxAttempts     = 3
          BackoffRate     = 2
        }]
        Catch = [{
          ErrorEquals = ["States.ALL"]
          Next        = "MarkNeedsAttention"
          ResultPath  = "$.error"
        }]
      }
      ChooseMedia = {
        Type = "Choice"
        Choices = [{
          Variable     = "$.type"
          StringEquals = "video"
          Next         = "StartVideo"
        }]
        Default = "ProcessImage"
      }
      ProcessImage = {
        Type     = "Task"
        Resource = aws_lambda_function.processing.arn
        Parameters = {
          "step"      = "process_image"
          "assetId.$" = "$.assetId"
        }
        Next = "MarkReady"
        ResultPath = "$.processed"
        Retry = [{
          ErrorEquals     = ["States.ALL"]
          IntervalSeconds = 4
          MaxAttempts     = 3
          BackoffRate     = 2
        }]
        Catch = [{
          ErrorEquals = ["States.ALL"]
          Next        = "MarkNeedsAttention"
          ResultPath  = "$.error"
        }]
      }
      StartVideo = {
        Type     = "Task"
        Resource = aws_lambda_function.processing.arn
        Parameters = {
          "step"      = "start_video"
          "assetId.$" = "$.assetId"
        }
        Next = "WaitVideo"
        Retry = [{
          ErrorEquals     = ["States.ALL"]
          IntervalSeconds = 4
          MaxAttempts     = 3
          BackoffRate     = 2
        }]
        Catch = [{
          ErrorEquals = ["States.ALL"]
          Next        = "MarkNeedsAttention"
          ResultPath  = "$.error"
        }]
      }
      WaitVideo = {
        Type    = "Wait"
        Seconds = 20
        Next    = "CheckVideo"
      }
      CheckVideo = {
        Type     = "Task"
        Resource = aws_lambda_function.processing.arn
        Parameters = {
          "step"      = "check_video"
          "assetId.$" = "$.assetId"
          "jobId.$"   = "$.jobId"
        }
        Next = "VideoDone"
        Catch = [{
          ErrorEquals = ["States.ALL"]
          Next        = "MarkNeedsAttention"
          ResultPath  = "$.error"
        }]
      }
      VideoDone = {
        Type = "Choice"
        Choices = [{
          Variable     = "$.jobStatus"
          StringEquals = "COMPLETE"
          Next         = "FinalizeVideo"
          }, {
          Variable     = "$.jobStatus"
          StringEquals = "ERROR"
          Next         = "MarkNeedsAttention"
        }]
        Default = "WaitVideo"
      }
      FinalizeVideo = {
        Type     = "Task"
        Resource = aws_lambda_function.processing.arn
        Parameters = {
          "step"      = "finalize_video"
          "assetId.$" = "$.assetId"
        }
        Next = "MarkReady"
        Catch = [{
          ErrorEquals = ["States.ALL"]
          Next        = "MarkNeedsAttention"
          ResultPath  = "$.error"
        }]
      }
      MarkReady = {
        Type     = "Task"
        Resource = aws_lambda_function.processing.arn
        Parameters = {
          "step"      = "mark_ready"
          "assetId.$" = "$.assetId"
        }
        Next = "Enrich"
      }
      Enrich = {
        Type     = "Task"
        Resource = aws_lambda_function.processing.arn
        Parameters = {
          "step"      = "enrich"
          "assetId.$" = "$.assetId"
        }
        Next = "Done"
        Retry = [{
          ErrorEquals     = ["States.ALL"]
          IntervalSeconds = 4
          MaxAttempts     = 3
          BackoffRate     = 2
        }]
        Catch = [{
          ErrorEquals = ["States.ALL"]
          Next        = "Done"
          ResultPath  = "$.enrichError"
        }]
      }
      MarkNeedsAttention = {
        Type     = "Task"
        Resource = aws_lambda_function.processing.arn
        Parameters = {
          "step"      = "mark_needs_attention"
          "assetId.$" = "$.assetId"
        }
        Next = "Done"
      }
      Done = {
        Type = "Succeed"
      }
    }
  })
}

resource "aws_cloudwatch_event_rule" "originals_created" {
  name        = "${var.project_name}-originals-created"
  description = "Start processing when an original lands in S3."
  event_pattern = jsonencode({
    source      = ["aws.s3"]
    detail-type = ["Object Created"]
    detail = {
      bucket = {
        name = [aws_s3_bucket.originals.bucket]
      }
      object = {
        key = [{ prefix = "originals/" }]
      }
    }
  })
}

resource "aws_cloudwatch_event_target" "processing" {
  rule     = aws_cloudwatch_event_rule.originals_created.name
  arn      = aws_sfn_state_machine.processing.arn
  role_arn = aws_iam_role.events.arn

}
