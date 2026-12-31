// More rows than any chart can show: stops a query that forgot to summarise.
const MAX_ROWS = 1000;
const CONNECT_TIMEOUT_S = 15;

/** Open a read-only session on an Oracle database (12.1 or later, no Oracle client needed). */
export async function connectOracle({ host, port = 1521, database, user, password, timeoutMs }, driver) {
  // Loaded on first use, so the app runs without it when it reads from a file.
  const oracledb = driver ?? (await import("oracledb")).default;
  const connection = await oracledb.getConnection({
    user,
    password,
    connectString: `${host}:${port}/${database}`,
    connectTimeout: CONNECT_TIMEOUT_S,
    transportConnectTimeout: CONNECT_TIMEOUT_S,
  });
  // A failed close must not hide the error that came before it: after a timeout
  // the session may already be gone.
  const close = () => connection.close().catch((err) => console.error("database close error:", err?.message ?? err));

  try {
    connection.callTimeout = timeoutMs;
    // Oracle itself now refuses INSERT, UPDATE, DELETE and MERGE, and every query
    // sees the figures as they were at this moment. It lasts until close().
    await connection.execute("SET TRANSACTION READ ONLY");
  } catch (err) {
    await close();
    throw err;
  }

  return {
    async query(sql) {
      const { rows } = await connection.execute(sql, [], {
        outFormat: oracledb.OUT_FORMAT_OBJECT,
        maxRows: MAX_ROWS + 1,
      });
      if (rows.length > MAX_ROWS) throw new Error(`more than ${MAX_ROWS} rows; summarise them in the query`);
      return rows;
    },
    close,
  };
}
