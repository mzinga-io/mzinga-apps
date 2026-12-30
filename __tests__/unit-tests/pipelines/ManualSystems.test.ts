import PipelineCredentials, {
  TakeCredentialSecrets,
} from "../../../src/collections/PipelineCredentials";
import {
  AddressOf,
  CredentialMismatch,
  CREDENTIAL_TYPES,
  FieldsOfType,
  WithSystemAddresses,
} from "../../../src/pipelines/CredentialModel";
import { CredentialStore } from "../../../src/pipelines/CredentialStore";
import { CONNECTORS } from "../../../src/pipelines/connectors";
import {
  FormValuesOf,
  MANUAL_SYSTEMS,
  ManualSystemOf,
} from "../../../src/pipelines/setup/ManualSystems";
import { SETUP_GUIDES } from "../../../src/pipelines/setup/SetupGuides";

const field = (name: string): any =>
  (PipelineCredentials.fields as any[]).find((f) => f.name === name);
const validate = (name: string, data: any) =>
  field(name).validate(data[name], { siblingData: data });
const take = (data: any, originalDoc?: any) =>
  TakeCredentialSecrets({
    data,
    originalDoc,
    operation: originalDoc ? "update" : "create",
    req: { context: {}, user: { roles: ["admin"] } },
  } as any) as any;

describe("Systems of the manual setup", () => {
  afterEach(() => jest.restoreAllMocks());

  it("have every work tool, and fill in only fields of their type", () => {
    const systems = MANUAL_SYSTEMS.flatMap((system) => system.systems);
    expect([...new Set(systems)].sort()).toEqual(
      Object.keys(CONNECTORS).sort(),
    );
    expect(new Set(MANUAL_SYSTEMS.map(({ id }) => id)).size).toBe(
      MANUAL_SYSTEMS.length,
    );
    for (const { id, type, values, note } of MANUAL_SYSTEMS) {
      expect(CREDENTIAL_TYPES).toContain(type);
      expect(note).not.toBe("");
      for (const name of Object.keys(values ?? {})) {
        expect([id, FieldsOfType(type).settings]).toEqual([
          id,
          expect.arrayContaining([name]),
        ]);
      }
      expect(validate("system", { system: id })).toBe(true);
    }
    expect(validate("system", { system: "other" })).toMatch(/Use one of/);
  });

  it("have an own server for Jira, Azure DevOps, GitHub and GitLab", () => {
    expect(
      MANUAL_SYSTEMS.filter((s) => s.isOwnServer).map(({ id }) => id),
    ).toEqual([
      "jira-server",
      "azure-devops-server",
      "github-server",
      "gitlab-server",
    ]);
  });

  it("are where every guide sends people", () => {
    for (const { manualSystem, systems } of SETUP_GUIDES) {
      expect(ManualSystemOf(manualSystem)?.systems).toEqual(
        expect.arrayContaining(systems),
      );
    }
  });

  it("leave nothing of the system that was chosen before", () => {
    expect(
      FormValuesOf(ManualSystemOf("gitlab-server"), ManualSystemOf("github")),
    ).toEqual({ type: "bearer", systemAddress: "" });
    expect(FormValuesOf(undefined, ManualSystemOf("teams-send"))).toEqual({
      sendIn: "header",
      sendName: "Authorization",
      sendPrefix: "",
    });
  });
});

describe("A credential for an own server", () => {
  const own: any = {
    name: "our-gitlab",
    type: "bearer",
    system: "gitlab-server",
    systemAddress: "https://gitlab.example.com:8443",
  };
  const saved = { ...own, hosts: ["gitlab.example.com"] };
  const step = (more = {}): any => ({
    blockType: "connector",
    system: "gitlab",
    credential: "our-gitlab",
    ...more,
  });

  it("goes to the server of its address when none is named", () => {
    jest.spyOn(CredentialStore, "IsAvailable").mockReturnValue(true);
    expect(validate("hosts", own)).toBe(true);
    expect(validate("systemAddress", own)).toBe(true);
    expect(take({ ...own, token: "example" }).hosts).toEqual([
      "gitlab.example.com",
    ]);
    expect(
      take({ ...own, hosts: ["*.example.com"], token: "example" }).hosts,
    ).toEqual(["*.example.com"]);
  });

  it("needs one of the two, and an address on its servers", () => {
    expect(validate("hosts", { type: "bearer" })).toMatch(/Name the servers/);
    expect(
      validate("systemAddress", { ...own, hosts: ["other.example.com"] }),
    ).toMatch(/one of the servers/);
    expect(
      validate("systemAddress", { ...own, systemAddress: "gitlab" }),
    ).not.toBe(true);
  });

  it("doesn't take the secret to a new server unasked", () => {
    jest.spyOn(CredentialStore, "IsAvailable").mockReturnValue(true);
    const stored = { ...saved, id: "1", storedSecrets: ["token"] };
    expect(() =>
      take({ hosts: [], systemAddress: "https://evil.example.org" }, stored),
    ).toThrow();
  });

  it("is used by a step without an address, instead of the public one", () => {
    const { steps } = WithSystemAddresses(
      { steps: [step(), step({ url: "https://gitlab.com" })] } as any,
      new Map([["our-gitlab", saved]]),
    );
    expect(steps.map(({ url }: any) => url)).toEqual([
      "https://gitlab.example.com:8443",
      "https://gitlab.com",
    ]);
    expect(AddressOf(step())).toBe("https://gitlab.com");
  });

  it("isn't used for another system", () => {
    const github = step({ system: "github" });
    const url = AddressOf(github, saved);
    expect(url).toBe("https://api.github.com");
    expect(
      CredentialMismatch(
        { name: "our-gitlab", kind: "http", url, field: "credential" } as any,
        saved,
      ),
    ).toBeTruthy();
    const jira: any = {
      guide: "jira",
      systemAddress: "https://example.atlassian.net",
    };
    expect(AddressOf(step(), jira)).toBe("https://gitlab.com");
  });
});
