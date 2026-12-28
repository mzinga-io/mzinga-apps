import { CredentialDoc, SecretName } from "./CredentialModel";
import { OneFile } from "./FileTasks";
import { asText, jsonata, secret, Task, text, TYPE } from "./FlowTasks";
import { MAX_FOUND, PipelineStorage, STORAGE_TASKS } from "./PipelineModel";

/** The clouds' own libraries repeat too, and what they refuse stays refused. */
export const STORAGE_RETRY = {
  type: "exponential",
  interval: "PT5S",
  maxInterval: "PT1M",
  maxAttempts: 5,
};

/** For each attempt: Amazon's client can wait for good. */
const STORAGE_TIMEOUT = "PT10M";

type Cloud = {
  /** Task types of the plugin start with this. */
  plugin: string;
  connection: Record<string, unknown>;
  /** Properties that name a file, from an expression with its name. */
  file: (name: string, task: "read" | "write" | "delete") => object;
  list: (prefix: string) => object;
  /** Kestra expressions on the output of the task. */
  found: string;
  uri: string;
};

const value = (credential: CredentialDoc, name: string) =>
  `{{ ${secret(SecretName(credential.name, name))} }}`;

export const awsConnection = (credential: CredentialDoc) => ({
  accessKeyId: credential.accessKeyId,
  secretKeyId: value(credential, "secretAccessKey"),
  region: credential.region,
});

export const googleConnection = (credential: CredentialDoc) => ({
  projectId: credential.projectId,
  serviceAccount: value(credential, "serviceAccount"),
});

export const alibabaConnection = (credential: CredentialDoc) => ({
  accessKeyId: credential.accessKeyId,
  accessKeySecret: value(credential, "secretAccessKey"),
  region: credential.region,
});

const CLOUDS: Record<
  string,
  (credential: CredentialDoc, bucket: string) => Cloud
> = {
  aws: (credential, bucket) => ({
    plugin: TYPE.s3,
    connection: {
      ...awsConnection(credential),
      ...(credential.storageAddress
        ? {
            endpointOverride: String(credential.storageAddress).replace(
              /\/+$/,
              "",
            ),
            forcePathStyle: true,
          }
        : {}),
      bucket,
    },
    file: (name) => ({ key: `{{ ${name}.name }}` }),
    list: (prefix) => ({ prefix, maxKeys: MAX_FOUND }),
    found: "objects",
    uri: "uri",
  }),
  google: (credential, bucket) => ({
    plugin: TYPE.gcs,
    connection: googleConnection(credential),
    // The plugin encodes names, unless they look encoded: so it gets them encoded.
    file: (name, task) => ({
      [{ read: "from", write: "to", delete: "uri" }[task]]:
        `gs://${bucket}/{{ ${name}.encoded }}`,
    }),
    list: (prefix) => ({
      from: `gs://${bucket}/${prefix}`,
      listingType: "RECURSIVE",
    }),
    found: "blobs",
    uri: "uri",
  }),
  "azure-storage": (credential, bucket) => ({
    plugin: TYPE.azureBlob,
    connection: {
      endpoint: `https://${credential.accountName}.blob.core.windows.net`,
      ...(credential.storageAccess === "sas"
        ? { sasToken: value(credential, "storageKey") }
        : {
            sharedKeyAccountName: credential.accountName,
            sharedKeyAccountAccessKey: value(credential, "storageKey"),
          }),
      container: bucket,
    },
    file: (name) => ({ name: `{{ ${name}.name }}` }),
    list: (prefix) => ({ prefix }),
    found: "blobs",
    uri: "blob.uri",
  }),
  alibaba: (credential, bucket) => ({
    plugin: TYPE.oss,
    connection: {
      ...alibabaConnection(credential),
      bucket,
    },
    file: (name) => ({ key: `{{ ${name}.name }}` }),
    list: (prefix) => ({ prefix }),
    found: "objects",
    uri: "uri",
  }),
};

/** A name in the storage: not empty, and what every cloud can hold. */
const nameOf = (
  type: string,
) => `$named := function($n) { ($s := $exists($n) and $type($n) != "null" ? $string($n) : "";
    $trim($s) = "" ? $error("There is no name for the file in the storage.") :
    $length($s) > 900 or $contains($s, /[\\x00-\\x1f\\x7f]/) ? $error("The name of the file in the storage is too long or has line breaks.") :
    ${
      // Kestra's plugin takes it for a space, and would use another file.
      type === "google"
        ? '$contains($s, "+") ? $error("Names with a plus sign do not work with Google Cloud Storage: " & $s) :'
        : ""
    } $s) };
  $encoded := function($n) { $join($map($split($n, "/"), function($p) { $encodeUrlComponent($p) }), "/") };`;

/** A step in the storage of a cloud; the next one gets `input` and what is new. */
export const storageStepTasks = (
  step: PipelineStorage,
  id: string,
  from: string,
  credential: CredentialDoc,
  pipelineId: string,
): Task[] => {
  const task = step.task;
  if (!STORAGE_TASKS.includes(task)) {
    throw new Error("Choose what to do in the cloud storage.");
  }
  const cloud = CLOUDS[credential.type](credential, step.bucket);
  const request = `outputs.${id}_request.value`;
  const call = `outputs.${id}_call`;
  const run = (type: string, properties: object): Task => ({
    id: `${id}_call`,
    type: `${cloud.plugin}.${type}`,
    ...cloud.connection,
    ...properties,
    timeout: STORAGE_TIMEOUT,
    retry: STORAGE_RETRY,
  });
  if (task === "list") {
    return [
      jsonata(
        `${id}_request`,
        from,
        `($p := (${step.prefix || '""'}); $s := $exists($p) and $type($p) != "null" ? $string($p) : ""; $contains($s, /[\\x00-\\x1f\\x7f]/) ? $error("The start of the names has line breaks.") : (0).{ "prefix": $s })`,
      ),
      run("List", {
        ...cloud.list(`{{ ${request}.prefix }}`),
        maxFiles: MAX_FOUND,
      }),
      jsonata(
        id,
        `{"input": ${from}, "found": {{ ${call}.${cloud.found} | toJson }}}`,
        asText(`(
    $input := input;
    $count(found) >= ${MAX_FOUND} ? $error("There are ${MAX_FOUND} files or more: name a longer start of the names.") :
    (
      $files := [$map(found[$substring($exists(key) ? key : name, -1) != "/"], function($f) { (0).{ "name": $exists($f.key) ? $f.key : $f.name, "size": $f.size, "modified": $exists($f.lastModified) ? $f.lastModified : $f.updateTime } })];
      (0).{ "input": $input, "found": $files }
    )
  )`),
      ),
    ];
  }
  const NAME = nameOf(credential.type);
  const names = `"name": $name, "encoded": $encoded($name)`;
  const base = `$split($name, "/")[-1]`;
  const requests = {
    read: `(${NAME} $name := $named((${step.key || "name"})); (0).{ ${names}, "base": ${base} })`,
    delete: `(${NAME} $name := $named((${step.key || "name"})); (0).{ ${names} })`,
    write: `(
  ${OneFile(pipelineId)} ${NAME}
  $chosen := $file((${step.file || "file"}), ${text(step.file || "file")});
  $name := $named((${step.key || "$chosen.name"}));
  (0).{ ${names}, "uri": $chosen.uri, "type": $chosen.type = "" ? "application/octet-stream" : $chosen.type }
)`,
  };
  const added = {
    read: `"file": {{ {'uri': ${call}.${cloud.uri}, 'name': ${request}.base, 'type': (${call}.contentType ?? '')} | toJson }}`,
    delete: `"deleted": {{ ${request}.name | toJson }}`,
    write: `"stored": {{ {'bucket': '${step.bucket}', 'name': ${request}.name} | toJson }}`,
  };
  const type = { read: "Download", write: "Upload", delete: "Delete" }[task];
  return [
    jsonata(`${id}_request`, from, requests[task]),
    run(type, {
      ...cloud.file(request, task),
      ...(task === "write"
        ? {
            from: `{{ ${request}.uri }}`,
            // The others go by the end of the name.
            ...(["aws", "google"].includes(credential.type)
              ? { contentType: `{{ ${request}.type }}` }
              : {}),
          }
        : {}),
    }),
    jsonata(id, `{"input": ${from}, ${added[task]}}`, asText("$")),
  ];
};
