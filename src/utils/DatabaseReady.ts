export type PingableDatabase = {
  connection?: {
    db?: {
      command: (
        command: { ping: 1 },
        options: { readPreference: "nearest" },
      ) => Promise<unknown>;
    };
  };
};

/**
 * True when MongoDB answers a ping on the connection Mzinga uses. It works
 * with every connection string (several hosts, `mongodb+srv://`, TLS). Any
 * member may answer: without a primary, pods that read from the secondaries
 * keep serving. The driver waits up to 30 seconds for a server, longer than a probe does.
 */
export const DatabaseReady = async (
  database: PingableDatabase | undefined,
  timeoutMs = 5000,
): Promise<boolean> => {
  const db = database?.connection?.db;
  if (!db) {
    return false;
  }
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      db.command({ ping: 1 }, { readPreference: "nearest" }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("timeout")), timeoutMs);
      }),
    ]);
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
};
