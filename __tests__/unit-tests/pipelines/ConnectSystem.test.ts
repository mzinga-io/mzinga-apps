import PipelineCredentials from "../../../src/collections/PipelineCredentials";
import { CONNECTORS } from "../../../src/pipelines/connectors";
import { WithSystemAddresses } from "../../../src/pipelines/CredentialModel";
import { CredentialProblems } from "../../../src/pipelines/PipelineCredentialCheck";
import { GenerateFlow } from "../../../src/pipelines/FlowGenerator";
import {
  CONNECT_ENDPOINT,
  TESTED_CONTEXT,
} from "../../../src/pipelines/setup/ConnectEndpoint";
import {
  ReadAnswersOf,
  SETUP_GUIDES,
  SetupGuideOf,
  SplitWorkflow,
  ValidateGuideAnswers,
  WithoutSecrets,
} from "../../../src/pipelines/setup/SetupGuides";
import {
  SetupTestDeps,
  TestSetup,
} from "../../../src/pipelines/setup/SetupTest";

const SECRET = "TOPSECRETVALUE";
const ID = "00000000-0000-0000-0000-00000000000a";
const TEAMS =
  "https://default00.aa.environment.api.powerplatform.com:443/powerautomate/automations/direct/workflows/abc/triggers/manual/paths/invoke?api-version=1&sp=%2Ftriggers%2Fmanual%2Frun&sv=1.0&sig=TOPSECRET%2BVALUE";
const ANSWERS: Record<string, Record<string, string>> = {
  jira: {
    site: "https://example.atlassian.net",
    account: "integration@example.com",
    token: SECRET,
  },
  azuredevops: {
    project: "https://dev.azure.com/example-org/My%20Project",
    use: "workItems",
    token: SECRET,
  },
  "azuredevops-app": {
    project: "https://dev.azure.com/example-org/example",
    use: "both",
    client: ID,
    tenant: ID,
    secret: SECRET,
  },
  "teams-send": { channel: "News", workflow: TEAMS },
  "teams-read": { team: ID, client: ID, tenant: ID, secret: SECRET },
};
const answer = (status: number, body: unknown = {}) =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
  });

const read = (guide: string, box: string, value: string) =>
  SetupGuideOf(guide)!
    .boxes.find(({ name }) => name === box)!
    .read(value);

let calls: { url: string; init: any }[];
const { fetch: realFetch } = SetupTestDeps;
const answerWith = (reply: (url: string) => Response) => {
  SetupTestDeps.fetch = (async (url: string, init: any) => {
    calls.push({ url, init });
    return reply(url);
  }) as any;
};
beforeEach(() => {
  calls = [];
});
afterEach(() => {
  SetupTestDeps.fetch = realFetch;
});

describe("Setup guides", () => {
  it("ask every box once, and are for systems that exist", () => {
    for (const guide of SETUP_GUIDES) {
      const shown = guide.steps({}).flatMap(({ boxes }) => boxes || []);
      expect([...shown].sort()).toEqual(
        guide.boxes.map(({ name }) => name).sort(),
      );
      expect(guide.boxes.filter(({ secret }) => secret)).toHaveLength(1);
      for (const system of guide.systems) {
        expect(CONNECTORS).toHaveProperty(system);
      }
      for (const { link } of guide.steps(ANSWERS[guide.id])) {
        expect(link?.url ?? "https://").toMatch(/^https:\/\//);
      }
    }
  });

  it("make credentials that the form accepts, without and with the answers", async () => {
    for (const guide of SETUP_GUIDES) {
      const { answers, problems } = ReadAnswersOf(guide, ANSWERS[guide.id], {
        complete: true,
      });
      expect(problems).toEqual([]);
      for (const [given, secretLater] of [
        [{}, true],
        [answers, false],
      ] as const) {
        const data: any = {
          type: guide.type,
          name: guide.credentialName,
          guide: guide.id,
          guideAnswers: WithoutSecrets(guide, given),
          secretLater,
          ...guide.credential(given),
        };
        for (const field of PipelineCredentials.fields as any[]) {
          if (field.validate) {
            expect([
              guide.id,
              field.name,
              await field.validate(data[field.name], { siblingData: data }),
            ]).toEqual([guide.id, field.name, true]);
          }
        }
      }
    }
  });

  it("still need everything when nobody enters it later", () => {
    const hosts: any = (PipelineCredentials.fields as any[]).find(
      ({ name }) => name === "hosts",
    );
    const siblingData = { type: "basic", guide: "jira", secretLater: false };
    expect(hosts.validate([], { siblingData })).not.toBe(true);
    expect(
      hosts.validate([], { siblingData: { type: "basic", secretLater: true } }),
    ).not.toBe(true);
  });

  it("take what people paste, and say what is wrong with the rest", () => {
    const jira = { value: "https://example.atlassian.net" };
    for (const value of [
      "example",
      "example.atlassian.net",
      "https://example.atlassian.net/jira/software/projects/ABC/boards/1?x=1",
    ]) {
      expect(read("jira", "site", value)).toEqual(jira);
    }
    for (const value of [
      "https://jira.example.com",
      "https://example.atlassian.net.evil.example",
      "https://10.0.0.1",
      "x y",
    ]) {
      expect(read("jira", "site", value)).toHaveProperty("problem");
    }
    const project = { value: "https://dev.azure.com/org/My%20Project" };
    for (const value of [
      "https://dev.azure.com/org/My%20Project/_boards/board/t/Team",
      "https://dev.azure.com/org/My Project",
      "https://org.visualstudio.com/DefaultCollection/My%20Project/_git/x",
    ]) {
      expect(read("azuredevops", "project", value)).toEqual(project);
    }
    expect(
      read("azuredevops", "project", "https://dev.azure.com/org"),
    ).toHaveProperty("problem", expect.stringMatching(/project is missing/));
    expect(read("teams-read", "secret", ID)).toHaveProperty(
      "problem",
      expect.stringMatching(/Secret ID/),
    );
    expect(
      read(
        "teams-read",
        "team",
        `https://teams.microsoft.com/l/team/x/conversations?groupId=${ID}&tenantId=${ID}`,
      ),
    ).toEqual({ value: ID });
    expect(read("jira", "token", "two words")).toHaveProperty("problem");
  });

  it("split the address of a workflow, so that its key is only in the secret", () => {
    expect(read("teams-send", "workflow", TEAMS)).toEqual({ value: TEAMS });
    const { address, key } = SplitWorkflow(TEAMS)!;
    expect(key).toBe("TOPSECRET+VALUE");
    expect(address).toBe(
      "https://default00.aa.environment.api.powerplatform.com/powerautomate/automations/direct/workflows/abc/triggers/manual/paths/invoke?api-version=1&sp=%2Ftriggers%2Fmanual%2Frun&sv=1.0",
    );
    for (const value of [
      TEAMS.replace(/&sig=.*/, ""),
      TEAMS.replace("api.powerplatform.com", "example.com"),
      TEAMS.replace("https:", "http:"),
      "https://example.webhook.office.com/webhookb2/abc",
    ]) {
      expect(read("teams-send", "workflow", value)).toHaveProperty("problem");
    }
  });

  it("never keep a secret among the answers", () => {
    for (const guide of SETUP_GUIDES) {
      const kept = WithoutSecrets(guide, ANSWERS[guide.id]);
      expect(JSON.stringify(kept)).not.toContain("TOPSECRET");
      expect(ValidateGuideAnswers(kept, guide.id)).toBe(true);
      expect(ValidateGuideAnswers(ANSWERS[guide.id], guide.id)).toMatch(
        /secret/,
      );
    }
    expect(ValidateGuideAnswers({ x: "y" }, "jira")).toMatch(/Not known/);
    expect(ValidateGuideAnswers({}, "nope")).not.toBe(true);
  });
});

describe("Test of the sign-in", () => {
  const good = (url: string) =>
    url.includes("/oauth2/")
      ? answer(200, { access_token: "T" })
      : url.includes("/myself")
        ? answer(200, { accountId: "1", displayName: "Mzinga <b>" })
        : url.endsWith("/channels")
          ? answer(200, { value: [{ id: "c1", displayName: "General" }] })
          : answer(200, { value: [] });

  it("works for every guide, only on the servers of the credential", async () => {
    answerWith(good);
    for (const guide of SETUP_GUIDES) {
      calls = [];
      const { answers } = ReadAnswersOf(guide, ANSWERS[guide.id]);
      const result = await TestSetup(guide.id, answers);
      expect([guide.id, result.ok]).toEqual([guide.id, true]);
      expect(result.message).not.toMatch(/[<>]|TOPSECRET/);
      const { hosts } = guide.credential(answers) as { hosts: string[] };
      for (const { url, init } of calls) {
        expect([...hosts, "login.microsoftonline.com"]).toContain(
          new URL(url).hostname,
        );
        expect(init.redirect).toBe("manual");
      }
    }
  });

  it("says what to do when it is refused, without the secret or the answer", async () => {
    const wrong: [string, number, string | undefined, RegExp][] = [
      ["jira", 401, "token", /integration@example\.com/],
      ["jira", 404, "site", /no Jira/],
      ["azuredevops", 203, "token", /refused/],
      ["azuredevops", 302, "token", /refused/],
      ["azuredevops", 403, "token", /Work Items/],
      ["azuredevops", 404, "project", /project/],
      ["teams-send", 401, "workflow", /refused/],
      ["teams-send", 404, "workflow", /no workflow/],
      ["jira", 500, undefined, /didn't expect/],
    ];
    for (const [guide, status, box, text] of wrong) {
      answerWith(() => answer(status, `<html>${SECRET}</html>`));
      const result: any = await TestSetup(guide, ANSWERS[guide]);
      expect([guide, status, result.ok, result.box]).toEqual([
        guide,
        status,
        false,
        box,
      ]);
      expect(result.message).toMatch(text);
      expect(result.message).not.toContain("TOPSECRET");
    }
  });

  it("explains the codes of Microsoft and missing permissions", async () => {
    for (const [code, box] of [
      ["7000215", "secret"],
      ["700016", "client"],
      ["90002", "tenant"],
      ["123", undefined],
    ]) {
      answerWith(() =>
        answer(400, { error_description: `AADSTS${code}: ${SECRET}` }),
      );
      const result: any = await TestSetup("teams-read", ANSWERS["teams-read"]);
      expect([result.ok, result.box]).toEqual([false, box]);
      expect(result.message).not.toContain(SECRET);
    }
    answerWith((url) => (url.includes("/messages") ? answer(403) : good(url)));
    expect(
      (await TestSetup("teams-read", ANSWERS["teams-read"])).message,
    ).toMatch(/ChannelMessage\.Read\.All/);
  });

  it("doesn't repeat an error that could name the address with its key", async () => {
    SetupTestDeps.fetch = (async (url: string) => {
      throw new Error(`failed: ${url}`);
    }) as any;
    const result = await TestSetup("teams-send", ANSWERS["teams-send"]);
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/can't reach/);
    expect(result.message).not.toContain("TOPSECRET");
  });
});

describe("Connect", () => {
  const send = async (body: unknown, more: any = {}) => {
    const writes: any[] = [];
    const tested: unknown[] = [];
    const res: any = {
      code: 200,
      set: () => res,
      status: (code: number) => ((res.code = code), res),
      json: (value: unknown) => ((res.body = value), res),
    };
    const req: any = {
      user: more.user === undefined ? { id: "u1" } : more.user,
      body,
      context: {},
    };
    const write = (args: any) => {
      writes.push(args);
      tested.push(req.context[TESTED_CONTEXT]);
      return { id: "c1", name: args.data.name ?? more.doc?.name };
    };
    req.payload = {
      collections: {
        "pipeline-credentials": {
          config: { access: { create: () => more.mayCreate !== false } },
        },
      },
      find: async () => ({ docs: [{ name: "jira" }] }),
      findByID: async () => more.doc ?? null,
      create: async (args: any) => write(args),
      update: async (args: any) => write(args),
    };
    await (CONNECT_ENDPOINT.handler as any)(req, res);
    return { ...res, writes, tested, context: req.context };
  };
  const body = { guide: "jira", answers: ANSWERS.jira };
  const works = () => answer(200, { accountId: "1", displayName: "M" });

  it("tests first, then saves with the rights of the caller", async () => {
    answerWith(works);
    const result = await send(body);
    expect(result.code).toBe(200);
    expect(JSON.stringify(result.body)).not.toContain(SECRET);
    expect(result.writes).toHaveLength(1);
    expect(result.writes[0]).toMatchObject({
      overrideAccess: false,
      data: {
        name: "jira-2",
        type: "basic",
        hosts: ["example.atlassian.net"],
        username: "integration@example.com",
        password: SECRET,
        guideAnswers: {
          site: "https://example.atlassian.net",
          account: "integration@example.com",
        },
      },
    });
    expect(result.tested).toEqual([true]);
    expect(result.context).toEqual({});
  });

  it("saves nothing when the system refuses, unless the person wants it", async () => {
    answerWith(() => answer(401));
    const refused = await send(body);
    expect([refused.code, refused.writes]).toEqual([422, []]);
    expect(refused.body.errors[0].path).toBe("token");
    calls = [];
    const anyway = await send({ ...body, withoutTest: true });
    expect([anyway.code, anyway.tested, calls]).toEqual([200, [false], []]);
  });

  it("goes on with a credential that waits, but not with another one", async () => {
    answerWith(works);
    const doc = { id: "c1", name: "crm", guide: "jira" };
    const done = await send({ ...body, id: "c1" }, { doc });
    expect(done.writes[0]).toMatchObject({ id: "c1", overrideAccess: false });
    expect(done.writes[0].data).not.toHaveProperty("name");
    const other = { ...doc, guide: null as any };
    expect((await send({ ...body, id: "c1" }, { doc: other })).code).toBe(409);
    expect((await send({ ...body, id: "zz" })).code).toBe(404);
  });

  it("calls nobody for somebody without the right, or with a wrong answer", async () => {
    answerWith(works);
    expect((await send(body, { user: null })).code).toBe(401);
    expect((await send(body, { mayCreate: false })).code).toBe(403);
    expect((await send({ ...body, guide: "nope" })).code).toBe(400);
    const site = "https://internal.example.com";
    const wrong = await send({
      ...body,
      answers: { ...ANSWERS.jira, site, token: "" },
    });
    expect(wrong.code).toBe(400);
    expect(wrong.body.errors.map((e: any) => e.path)).toEqual([
      "site",
      "token",
    ]);
    expect(calls).toEqual([]);
  });
});

describe("Address of the system", () => {
  const step = (more = {}) => ({
    blockType: "connector",
    system: "jira",
    operation: "getIssue",
    credential: "jira",
    values: { issue: "ABC-1" },
    ...more,
  });
  const pipeline = (publication: any, enabled = true): any => ({
    id: "p1",
    name: "x",
    enabled,
    trigger: { type: "schedule", schedule: "0 0 1 1 *" },
    steps: [],
    publications: [publication],
  });
  const waiting: any = {
    name: "jira",
    type: "basic",
    guide: "jira",
    hosts: [],
    missingSecrets: ["password"],
  };
  const connected: any = {
    name: "jira",
    type: "basic",
    username: "integration@example.com",
    hosts: ["example.atlassian.net"],
    systemAddress: "https://example.atlassian.net",
    storedSecrets: ["password"],
  };
  const check = (p: any, credential: any) =>
    CredentialProblems(p, null, {
      payload: { find: async () => ({ docs: [credential] }) },
    });

  it("comes from the credential when the step has none", () => {
    const byName = new Map([["jira", connected]]);
    const filled = WithSystemAddresses(
      {
        steps: [{ blockType: "forEach", steps: [step()] }],
        publications: [step({ url: "https://own.example.com" })],
      } as any,
      byName,
    );
    expect(filled.steps[0].steps[0].url).toBe("https://example.atlassian.net");
    expect(filled.publications[0].url).toBe("https://own.example.com");
    const flow = GenerateFlow(pipeline(step()), byName, {
      mzingaUrl: "http://mzinga",
    });
    expect(JSON.stringify(flow)).toContain("https://example.atlassian.net");
  });

  it("lets a pipeline name a credential that isn't connected, but not run", async () => {
    expect(await check(pipeline(step(), false), waiting)).toEqual([]);
    expect(await check(pipeline(step()), waiting)).toHaveLength(1);
    expect(await check(pipeline(step()), connected)).toEqual([]);
    const without = { ...connected, systemAddress: null as any };
    expect((await check(pipeline(step()), without))[0].message).toMatch(
      /Enter the address/,
    );
  });
});
