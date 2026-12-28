import { describe, expect, it } from "@jest/globals";
import { generateKeyPairSync } from "crypto";
import jsonata from "jsonata";
import PipelineCredentials, {
  TakeCredentialSecrets,
} from "../../../src/collections/PipelineCredentials";
import {
  CredentialMismatch,
  FitsUse,
  NeedsAdminForStorage,
  ReadServiceAccount,
  TakeSecrets,
  ValidateBucket,
  ValidateBuckets,
  ValidateRegion,
} from "../../../src/pipelines/CredentialModel";
import { GenerateFlow } from "../../../src/pipelines/FlowGenerator";
import {
  FindUnknownBlocks,
  STORAGE_TASKS,
  ValidatePublications,
} from "../../../src/pipelines/PipelineModel";

const privateKey = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
}).privateKey;
const keyFile = (x = {}) =>
  JSON.stringify(
    {
      type: "service_account",
      project_id: "my-project",
      private_key_id: "abc",
      private_key: privateKey,
      client_email: "a@my-project.iam.gserviceaccount.com",
      token_uri: "https://evil.example.com/token",
      universe_domain: "evil.example.com",
      ...x,
    },
    null,
    2,
  );

const aws = {
  name: "aws",
  type: "aws",
  accessKeyId: "AKIDX",
  region: "eu-west-1",
  buckets: ["reports"],
  models: ["eu.anthropic.x:0"],
};
const google = {
  name: "g",
  type: "google",
  projectId: "my-project",
  region: "europe-west1",
  buckets: ["reports"],
  models: ["gemini-x"],
};
const azure = {
  name: "az",
  type: "azure-storage",
  accountName: "account1",
  storageAccess: "key",
  buckets: ["reports"],
};
const alibaba = { ...aws, name: "ali", type: "alibaba", models: [] };
const credentials = new Map<string, any>(
  [aws, google, azure, alibaba].map((c) => [c.name, c]),
);

const FILE = {
  uri: "kestra:///mzinga/pipelines/abc/executions/r1/a.csv",
  name: "a.csv",
  type: "text/csv",
};
const storage = (x: any): any => ({
  blockType: "storage",
  name: "s",
  credential: "aws",
  bucket: "reports",
  ...x,
});
const generate = (step: any, creds = credentials): any =>
  GenerateFlow(
    {
      id: "abc",
      name: "Test",
      enabled: true,
      trigger: { type: "schedule", schedule: "0 7 * * *" },
      steps: [step],
      publications: [],
    } as any,
    creds,
    { mzingaUrl: "http://mzinga-api:3000" },
  );
const all = (tasks: any[]): any[] =>
  (tasks || []).flatMap((t) => [t, ...all(t.tasks)]);
const task = (flow: any, id: string) =>
  all(flow.tasks).find((t) => t.id === id);
const evaluate = async (expression: string, input: unknown) => {
  const value = await jsonata(expression).evaluate(input);
  return typeof value === "string"
    ? JSON.parse(value)
    : JSON.parse(JSON.stringify(value));
};
const prepare = (step: any, input: unknown) =>
  evaluate(task(generate(storage(step)), "step1_request").expression, input);

describe("cloud storage (K34)", () => {
  it.each(
    ["aws", "g", "az", "ali"].flatMap((credential) =>
      STORAGE_TASKS.map((name) => [credential, name] as const),
    ),
  )("%s: %s has a time limit and keeps secrets out", (credential, name) => {
    const flow = generate(storage({ credential, task: name }));
    const call = task(flow, "step1_call");
    expect(call.timeout).toBe("PT10M");
    expect(call.retry.maxAttempts).toBe(5);
    const secrets = [
      "secretKeyId",
      "accessKeySecret",
      "serviceAccount",
      "sharedKeyAccountAccessKey",
    ].filter((property) => call[property]);
    expect(secrets).toHaveLength(1);
    expect(call[secrets[0]]).toMatch(/^\{\{ secret\('[A-Z_]+'\) \}\}$/);
    expect(FindUnknownBlocks({ steps: [storage({ task: name })] })).toEqual([]);
  });

  it("goes to the server of the credential", () => {
    const call = (x: any, c?: any) =>
      task(
        generate(storage({ task: "read", ...x }), c && new Map([[c.name, c]])),
        "step1_call",
      );
    expect(call({})).toMatchObject({
      region: "eu-west-1",
      bucket: "reports",
    });
    expect(call({})).not.toHaveProperty("endpointOverride");
    expect(
      call({}, { ...aws, storageAddress: "https://s3.example.com/" }),
    ).toMatchObject({
      endpointOverride: "https://s3.example.com",
      forcePathStyle: true,
    });
    expect(call({ credential: "az" })).toMatchObject({
      endpoint: "https://account1.blob.core.windows.net",
      container: "reports",
    });
    const sas = call({ credential: "az" }, { ...azure, storageAccess: "sas" });
    expect(sas.sasToken).toContain("STORAGEKEY_AZ");
    expect(sas).not.toHaveProperty("sharedKeyAccountAccessKey");
  });

  it("names files with any letters, encoded for Google", async () => {
    const key = '"dir/è #1.csv"';
    expect(await prepare({ task: "write", key }, { file: FILE })).toMatchObject(
      {
        name: "dir/è #1.csv",
        encoded: "dir/%C3%A8%20%231.csv",
        uri: FILE.uri,
        type: "text/csv",
      },
    );
    // Empty: the file's own name, or the item of a list that was found.
    expect(await prepare({ task: "write" }, { file: FILE })).toMatchObject({
      name: "a.csv",
    });
    expect(
      await prepare({ task: "read" }, { name: "x/y.pdf", size: 3 }),
    ).toMatchObject({ name: "x/y.pdf", base: "y.pdf" });
  });

  it("refuses names it can't use, and files of other pipelines", async () => {
    const refused = (step: any, input: unknown) =>
      prepare(step, input).then(
        () => "accepted",
        (e) => e.message,
      );
    for (const name of ["", " ", null]) {
      expect(await refused({ task: "delete" }, { name })).toContain("no name");
    }
    expect(await refused({ task: "delete" }, {})).toContain("no name");
    expect(await refused({ task: "read" }, { name: "a\nb" })).toContain(
      "line breaks",
    );
    // Kestra's plugin would use "a b" instead.
    for (const name of STORAGE_TASKS.filter((t) => t !== "list")) {
      expect(
        await refused(
          { credential: "g", task: name, key: '"a+b"' },
          { file: FILE },
        ),
      ).toContain("plus sign");
    }
    expect(
      await refused(
        { task: "write" },
        {
          file: {
            ...FILE,
            uri: "kestra:///mzinga/pipelines/other/executions/r/a",
          },
        },
      ),
    ).toContain("no file of this pipeline");
  });

  it("gives the same list for every cloud, and never a part of it", async () => {
    const { expression } = task(generate(storage({ task: "list" })), "step1");
    const modified = "2026-12-01T10:00:00Z";
    expect(
      await evaluate(expression, {
        input: { a: 1 },
        found: [
          { key: "dir/", size: 0, lastModified: modified },
          { key: "dir/a.csv", size: 5, lastModified: modified, etag: "x" },
          { name: "b.csv", size: 6, updateTime: modified },
        ],
      }),
    ).toEqual({
      input: { a: 1 },
      found: [
        { name: "dir/a.csv", size: 5, modified },
        { name: "b.csv", size: 6, modified },
      ],
    });
    expect(
      await evaluate(expression, { input: null, found: [] }),
    ).toMatchObject({ found: [] });
    await expect(
      evaluate(expression, {
        found: Array.from({ length: 1000 }, (_, i) => ({ key: `${i}` })),
      }),
    ).rejects.toMatchObject({
      message: expect.stringContaining("1000 files or more"),
    });
  });

  it("counts writing and deleting as something that the pipeline does", () => {
    const check = (name: string) =>
      ValidatePublications([], [storage({ task: name })]);
    expect(check("write")).toBe(true);
    expect(check("delete")).toBe(true);
    expect(check("list")).not.toBe(true);
    expect(check("read")).not.toBe(true);
  });
});

describe("Bedrock and Vertex AI (K42)", () => {
  const ai = (x: any = {}): any => ({
    blockType: "ai",
    name: "a",
    task: "ask",
    credential: "aws",
    instructions: "Sum up",
    ...x,
  });
  it("asks Bedrock in the region of the credential", () => {
    const flow = generate(ai({ maxTokens: 50 }));
    expect(task(flow, "step1_call")).toMatchObject({
      type: "io.kestra.plugin.aws.bedrock.Converse",
      region: "eu-west-1",
      modelId: "eu.anthropic.x:0",
      system: "Sum up",
      inferenceConfig: { maxTokens: 50 },
    });
    expect(task(flow, "step1_check").runIf).toContain("max_tokens");
    const classify = generate(ai({ task: "classify", classes: ["bug"] }));
    expect(task(classify, "step1_call").system).toContain("nothing else: bug.");
  });
  it("asks Vertex AI in the project and region of the credential", () => {
    expect(
      task(generate(ai({ credential: "g" })), "step1_call").provider,
    ).toMatchObject({
      type: "io.kestra.plugin.ai.provider.GoogleVertexAI",
      modelName: "gemini-x",
      location: "europe-west1",
      projectId: "my-project",
    });
  });
});

describe("credentials of clouds", () => {
  it("makes a Google key file again from its safe parts", () => {
    const read: any = ReadServiceAccount(keyFile());
    const secret = JSON.parse(read.secret);
    expect(secret.token_uri).toBe("https://oauth2.googleapis.com/token");
    expect(read.secret).not.toContain("evil");
    expect(secret.private_key).toBe(privateKey);
    expect(read).toMatchObject({
      projectId: "my-project",
      clientEmail: "a@my-project.iam.gserviceaccount.com",
    });
    // These would read files or start programs in Kestra.
    for (const type of ["external_account", "authorized_user", undefined]) {
      expect(ReadServiceAccount(keyFile({ type }))).toMatch("service account");
    }
    expect(ReadServiceAccount("{")).toMatch("whole key file");
    expect(ReadServiceAccount("null")).toMatch("service account");
    for (const x of [
      { project_id: "a/../b" },
      { client_email: "a@example.com" },
      { private_key: "x" },
    ]) {
      expect(ReadServiceAccount(keyFile(x))).toMatch("isn't complete");
    }
  });

  it("takes project and account from the key, not from the caller", () => {
    const sent = {
      name: "g",
      type: "google",
      projectId: "other",
      clientEmail: "other",
      buckets: ["reports"],
    };
    const taken = TakeSecrets({ ...sent, serviceAccount: keyFile() });
    expect(taken.problems).toEqual([]);
    expect(taken.data).toMatchObject({
      projectId: "my-project",
      clientEmail: "a@my-project.iam.gserviceaccount.com",
      storedSecrets: ["serviceAccount"],
    });
    expect(JSON.stringify(taken.data)).not.toContain("PRIVATE KEY");
    expect(taken.changes).toHaveProperty("SERVICEACCOUNT_G");
    const wrong = TakeSecrets({ ...sent, serviceAccount: "nonsense" });
    expect(wrong.problems).toHaveLength(1);
    expect(JSON.stringify(wrong)).not.toContain("nonsense");
    // Later, without a new key, both stay as they are.
    const later = TakeSecrets({ projectId: "other", description: "x" }, {
      ...taken.data,
      name: "g",
      type: "google",
    } as any);
    expect(later.problems).toEqual([]);
    expect(later.data).not.toHaveProperty("projectId");
  });

  it("asks for the secret again when it would go somewhere else", () => {
    const saved: any = { ...azure, storedSecrets: ["storageKey"] };
    expect(TakeSecrets({ accountName: "other1" }, saved).problems).toHaveLength(
      1,
    );
    expect(TakeSecrets({ buckets: ["b-2"] }, saved).problems).toEqual([]);
    const s3: any = { ...aws, storedSecrets: ["secretAccessKey"] };
    expect(
      TakeSecrets({ storageAddress: "https://s3.example.com" }, s3).problems,
    ).toHaveLength(1);
  });

  it("lets only an admin choose another S3 server", () => {
    const storageAddress = "https://minio.internal";
    expect(NeedsAdminForStorage(aws)).toBe(false);
    expect(NeedsAdminForStorage({ ...aws, storageAddress })).toBe(true);
    expect(
      NeedsAdminForStorage({ storageAddress }, {
        ...aws,
        storageAddress,
      } as any),
    ).toBe(false);
    const save = (role: string) =>
      TakeCredentialSecrets({
        data: { ...aws, storageAddress, secretAccessKey: "x" },
        operation: "create",
        req: { user: { roles: [role] }, context: {} },
      } as any);
    expect(() => save("pipelines-admin")).toThrow();
  });

  it("only fits where its buckets and models allow it", () => {
    const why = (credential: any, use: any) =>
      CredentialMismatch(
        { field: "f", name: credential.name, ...use },
        credential,
      );
    const inBucket = { kind: "storage", bucket: "reports" };
    expect(why(aws, inBucket)).toBeNull();
    expect(why(aws, { kind: "storage", bucket: "b" })).toMatch("bucket b");
    expect(why({ ...aws, type: "ai" }, inBucket)).toMatch("can't be used");
    expect(why(aws, { kind: "ai" })).toBeNull();
    expect(why(aws, { kind: "ai", model: "m" })).toMatch("model m");
    expect(why({ ...aws, models: [] }, { kind: "ai" })).toMatch("no models");
    expect(why({ ...google, region: null }, { kind: "ai" })).toMatch(
      "no region",
    );
    expect(why({ ...google, region: null }, inBucket)).toBeNull();
    expect(FitsUse("azure-storage", "ai")).toBe(false);
    expect(FitsUse("aws", "http")).toBe(false);
  });

  it("checks regions and buckets, which become part of addresses", () => {
    for (const ok of ["eu-west-1", "europe-west1", "global", "us-gov-west-1"]) {
      expect(ValidateRegion(ok)).toBe(true);
    }
    for (const bad of ["", "eu.evil.com/", "EU", "a@b", "eu-west-1#", null]) {
      expect(ValidateRegion(bad)).not.toBe(true);
    }
    expect(ValidateBucket("my.bucket_1-x")).toBe(true);
    for (const bad of ["", "a", "a/b", "A-b", "a..b", "{{x}}", 5]) {
      expect(ValidateBucket(bad)).not.toBe(true);
    }
    expect(ValidateBuckets([], { type: "aws", models: ["m"] })).toBe(true);
    expect(ValidateBuckets([], { type: "aws", models: [] })).not.toBe(true);
    expect(ValidateBuckets([], { type: "alibaba" })).not.toBe(true);
  });

  it("follows the tenant's list of allowed servers", () => {
    const region: any = PipelineCredentials.fields.find(
      (f: any) => f.name === "region",
    );
    const check = (siblingData: any) =>
      region.validate(siblingData.region, { siblingData });
    process.env.HOOKS_ALLOWED_URL_PATTERNS = "*.amazonaws.com";
    try {
      expect(check(aws)).toBe(true);
      expect(check(alibaba)).not.toBe(true);
      expect(check(google)).not.toBe(true);
    } finally {
      delete process.env.HOOKS_ALLOWED_URL_PATTERNS;
    }
    expect(check(alibaba)).toBe(true);
    expect(check({ ...google, region: null })).toBe(true);
    expect(check({ ...aws, region: null })).not.toBe(true);
  });
});
