locals {
  originals_bucket = "${var.project_name}-originals-${var.aws_account_id}-${var.aws_region}"
  derived_bucket   = "${var.project_name}-derived-${var.aws_account_id}-${var.aws_region}"
  site_bucket      = "${var.project_name}-site-${var.aws_account_id}-${var.aws_region}"
  table_name       = var.project_name
  break_glass_arn  = aws_iam_role.break_glass.arn
}
