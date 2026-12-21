import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DeleteCommand, DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import type { Row, RowStore } from "@photovault/shared";

export class DynamoRows implements RowStore {
  constructor(
    private readonly tableName: string,
    private readonly doc = DynamoDBDocumentClient.from(new DynamoDBClient({})),
  ) {}

  async get(pk: string, sk: string): Promise<Row | null> {
    const result = await this.doc.send(new GetCommand({ TableName: this.tableName, Key: { pk, sk } }));
    return (result.Item as Row | undefined) ?? null;
  }

  async put(row: Row): Promise<void> {
    await this.doc.send(new PutCommand({ TableName: this.tableName, Item: row }));
  }

  async delete(pk: string, sk: string): Promise<void> {
    await this.doc.send(new DeleteCommand({ TableName: this.tableName, Key: { pk, sk } }));
  }

  async query(pk: string): Promise<Row[]> {
    const rows: Row[] = [];
    let start: Record<string, unknown> | undefined;
    do {
      const result = await this.doc.send(new QueryCommand({
        TableName: this.tableName,
        KeyConditionExpression: "pk = :pk",
        ExpressionAttributeValues: { ":pk": pk },
        ExclusiveStartKey: start,
      }));
      rows.push(...((result.Items ?? []) as Row[]));
      start = result.LastEvaluatedKey;
    } while (start);
    return rows;
  }
}
