import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import pg from "pg";
import { createPostgresAccountStore } from "../local-account-service/db.mjs";
import { AccountAlreadyExistsError } from "../local-account-service/errors.mjs";
import { verifyPassword } from "../local-account-service/passwords.mjs";

const { Pool } = pg;
const databaseUrl = process.env.LOCAL_ACCOUNT_TEST_DATABASE_URL;
const postgresTest = databaseUrl ? test : test.skip;

postgresTest("postgres account store persists credentials and state", async () => {
  const pool = new Pool({ connectionString: databaseUrl, max: 2 });
  const store = createPostgresAccountStore({ pool });
  const username = `test-${randomBytes(6).toString("hex")}`;
  const password = "test-password-1";
  try {
    await store.ensureSchema();

    const created = await store.createAccount({
      username,
      displayName: "Test Account",
      password,
    });
    assert.equal(created.username, username);
    assert.match(created.userId, /^local-/u);

    const internal = await store.findByUsername(username);
    assert.ok(internal);
    assert.notEqual(internal.password_hash, password);
    assert.ok(internal.password_salt);
    assert.equal(await verifyPassword(password, internal), true);
    assert.equal(await verifyPassword("wrong-password", internal), false);

    await assert.rejects(
      store.createAccount({ username, displayName: "Duplicate", password }),
      (error) => error instanceof AccountAlreadyExistsError,
    );

    await store.setDisabled(username, true);
    const disabled = await store.findByUsername(username);
    assert.equal(disabled.disabled, true);
    assert.equal(await verifyPassword(password, disabled), false);

    await store.setDisabled(username, false);
    await store.updatePassword(username, "test-password-2");
    const updated = await store.findByUsername(username);
    assert.equal(await verifyPassword(password, updated), false);
    assert.equal(await verifyPassword("test-password-2", updated), true);

    const accounts = await store.listAccounts();
    assert.ok(accounts.some((account) => account.username === username));
    assert.equal(
      accounts.some((account) => "password_hash" in account || "password_salt" in account),
      false,
    );
  } finally {
    await pool.query("DELETE FROM accounts WHERE username = $1", [username]).catch(() => undefined);
    await store.close();
  }
});
