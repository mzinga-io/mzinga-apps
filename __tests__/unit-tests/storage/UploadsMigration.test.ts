import fs from "fs";
import os from "os";
import path from "path";
import { CloudStorageConfig } from "../../../src/storage/CloudStorageConfig";
import { CloudStoragePlugin } from "../../../src/storage/CloudStoragePlugin";
import { UploadsMigration } from "../../../src/storage/UploadsMigration";

const settings = CloudStorageConfig.Parse({
  STORAGE_PROVIDER: "s3",
  S3_BUCKET: "b",
  S3_REGION: "eu-west-1",
  STORAGE_PREFIX: "acme",
}) as any;

describe("storage", () => {
  describe("UploadsMigration.Run", () => {
    let dir: string;
    let handleUpload: jest.Mock;
    let adapterFactory: jest.Mock;

    const createPayload = (docsBySlug: Record<string, any[]>) => {
      const collection = (slug: string, upload = true) => ({
        config: {
          slug,
          fields: [],
          ...(upload ? { upload: { staticDir: path.join(dir, slug) } } : {}),
        },
      });
      return {
        collections: {
          files: collection("files"),
          media: collection("media"),
          stories: collection("stories", false),
        },
        config: { paths: { configDir: "/" } },
        db: { name: "mongoose", updateOne: jest.fn() },
        find: jest.fn(async ({ collection }) => ({
          docs: docsBySlug[collection] || [],
        })),
      } as any;
    };

    const write = (slug: string, filename: string, content = "x") => {
      fs.mkdirSync(path.join(dir, slug), { recursive: true });
      fs.writeFileSync(path.join(dir, slug, filename), content);
    };

    beforeEach(() => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), "mzinga-migration-"));
      handleUpload = jest.fn();
      adapterFactory = jest.fn(() => ({ handleUpload }));
      jest
        .spyOn(CloudStoragePlugin, "CreateAdapter")
        .mockReturnValue(adapterFactory as any);
    });

    afterEach(() => {
      jest.restoreAllMocks();
      fs.rmSync(dir, { recursive: true, force: true });
    });

    it("uploads the file and its image sizes, then sets the prefix", async () => {
      write("media", "a.png", "original");
      write("media", "a-thumb.png", "thumb");
      const payload = createPayload({
        media: [
          {
            id: "m1",
            filename: "a.png",
            mimeType: "image/png",
            sizes: {
              thumbnail: { filename: "a-thumb.png", mimeType: "image/png" },
              empty: { filename: null },
            },
          },
        ],
      });

      const reports = await UploadsMigration.Run({ payload, settings });

      expect(payload.find).toHaveBeenCalledWith(
        expect.objectContaining({
          collection: "media",
          overrideAccess: true,
          pagination: false,
          where: {
            or: [{ prefix: { exists: false } }, { prefix: { equals: "" } }],
          },
        }),
      );
      expect(adapterFactory).toHaveBeenCalledWith(
        expect.objectContaining({ prefix: "acme/media" }),
      );
      expect(handleUpload.mock.calls.map(([a]) => a.file.filename)).toEqual([
        "a.png",
        "a-thumb.png",
      ]);
      expect(handleUpload.mock.calls[0][0]).toMatchObject({
        data: { prefix: "acme/media" },
        file: { filesize: 8, mimeType: "image/png" },
      });
      expect(handleUpload.mock.calls[0][0].file.buffer.toString()).toBe(
        "original",
      );
      expect(payload.db.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({
          collection: "media",
          data: { prefix: "acme/media" },
          where: { id: { equals: "m1" } },
        }),
      );
      expect(reports.find((r) => r.slug === "media")).toMatchObject({
        pending: 1,
        migrated: 1,
        failed: [],
      });
    });

    it("leaves a document on local storage when a file is missing", async () => {
      write("files", "ok.pdf");
      const payload = createPayload({
        files: [
          { id: "f1", filename: "missing.pdf", mimeType: "application/pdf" },
          { id: "f2", filename: "ok.pdf", mimeType: "application/pdf" },
        ],
      });

      const [files] = await UploadsMigration.Run({ payload, settings });

      expect(files).toMatchObject({ pending: 2, migrated: 1 });
      expect(files.failed).toEqual([
        { id: "f1", reason: "missing local file(s): missing.pdf" },
      ]);
      expect(handleUpload).toHaveBeenCalledTimes(1);
      expect(payload.db.updateOne).toHaveBeenCalledTimes(1);
      expect(payload.db.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: { equals: "f2" } } }),
      );
    });

    it("does not set the prefix when an upload fails", async () => {
      write("files", "a.pdf");
      handleUpload.mockRejectedValueOnce(new Error("AccessDenied"));
      const payload = createPayload({
        files: [{ id: "f1", filename: "a.pdf" }],
      });

      const [files] = await UploadsMigration.Run({ payload, settings });

      expect(files.failed).toEqual([{ id: "f1", reason: "AccessDenied" }]);
      expect(payload.db.updateOne).not.toHaveBeenCalled();
    });

    it("changes nothing in a dry run", async () => {
      write("files", "a.pdf");
      const payload = createPayload({
        files: [{ id: "f1", filename: "a.pdf" }, { id: "f2" }],
      });

      const [files] = await UploadsMigration.Run({
        payload,
        settings,
        dryRun: true,
      });

      expect(files).toMatchObject({ pending: 2, migrated: 1, withoutFile: 1 });
      expect(handleUpload).not.toHaveBeenCalled();
      expect(payload.db.updateOne).not.toHaveBeenCalled();
    });

    it("sets the prefix on documents without a file", async () => {
      const payload = createPayload({ files: [{ id: "f1" }] });
      const [files] = await UploadsMigration.Run({
        payload,
        settings,
        collections: ["files"],
      });
      expect(files).toMatchObject({ withoutFile: 1, failed: [] });
      expect(payload.db.updateOne).toHaveBeenCalledTimes(1);
    });

    it("rejects collections that are not cloud storage targets", async () => {
      const payload = createPayload({});
      await expect(
        UploadsMigration.Run({ payload, settings, collections: ["stories"] }),
      ).rejects.toThrow(/Not cloud storage collections: stories/);
    });
  });
});
