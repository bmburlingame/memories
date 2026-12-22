import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

function read(path: string) {
  return readFileSync(resolve(path), "utf8");
}

describe("IAM and bucket policy", () => {
  const originals = read("infra/app/s3.tf");
  const iam = read("infra/app/iam.tf");
  const backup = read("infra/backup/main.tf");
  const policyJson = JSON.parse(read("infra/app/policies/originals-bucket-policy.json"));

  it("lets only the API role and break-glass erase original versions", () => {
    expect(originals).toContain("DenyDeleteObjectExceptBreakGlass");
    expect(originals).toContain("s3:DeleteObject");
    expect(originals).toContain("s3:DeleteObjectVersion");
    expect(originals).toContain("local.break_glass_arn");
    expect(read("infra/app/variables.tf")).toContain("photovault-break-glass");
    expect(originals).toContain("values   = [local.break_glass_arn, aws_iam_role.api.arn]");
    expect(policyJson.Statement[0].Action).toBe("s3:DeleteObject");
    expect(policyJson.Statement[1].Action).toBe("s3:DeleteObjectVersion");
    expect(policyJson.Statement[1].Effect).toBe("Deny");
    expect(policyJson.Statement[0].Effect).toBe("Deny");
  });

  it("keeps the API away from backups and processing away from originals", () => {
    const apiDoc = iam.split('data "aws_iam_policy_document" "api"')[1].split('resource "aws_iam_role_policy" "api"')[0];
    const processingDoc = iam.split('data "aws_iam_policy_document" "processing"')[1].split('resource "aws_iam_role_policy" "processing"')[0];
    expect(apiDoc).not.toMatch(/"s3:DeleteObject"/);
    expect(apiDoc).not.toContain("backup_bucket");
    expect(apiDoc).not.toContain("BypassGovernance");
    expect(processingDoc).toContain("DerivedReadWriteDelete");
    const originalsRead = processingDoc.split("OriginalsRead")[1].split("DerivedReadWriteDelete")[0];
    expect(originalsRead).not.toMatch(/s3:DeleteObject/);
    expect(processingDoc).toMatch(/sid = "OriginalsRead"[\s\S]*s3:GetObject/);
  });

  it("keeps backup delete-marker replication off and requires MFA for break-glass", () => {
    const s3 = read("infra/app/s3.tf");
    expect(s3).toContain('status = "Disabled"');
    expect(s3).not.toContain("s3:ReplicateDelete");
    expect(iam).toContain("aws:MultiFactorAuthPresent");
    expect(backup).toContain("DenyDeleteObjectExceptBreakGlass");
    expect(backup).toContain("GOVERNANCE");
  });
});
