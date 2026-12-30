import fs from "fs/promises";
import { printSchema } from "graphql";
import type { Payload } from "mzinga";
import { MZingaLogger } from "./MZingaLogger";

export const GraphQLUtils = {
  generateSchema: async (payload: Payload) => {
    const file = payload.config.graphQL.schemaOutputFile;
    try {
      await fs.writeFile(file, printSchema(payload.schema));
    } catch (error) {
      // Only a copy for developers: a read-only folder must not stop the server.
      MZingaLogger.Instance?.debug(`[GRAPHQL] ${file} not written: ${error}`);
    }
  },
};
