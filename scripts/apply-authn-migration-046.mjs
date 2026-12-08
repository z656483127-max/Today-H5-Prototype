// Apply migration 046 (admin role + account status + audit log + invite
// codes) to the authn database. Opens the database named by
// TOMORROW_AUTHN_DB (or the default path) and creates it when missing, in
// which case the full schema already includes the new columns and tables.
// Prints a one-line JSON summary. Exit 0 on success, 1 on error.
import { ensureAdminSchema, withAuthDatabase } from '../server/tomorrow/authn/store.js';

try {
  const columnsAdded = withAuthDatabase(process.env, (db) => ensureAdminSchema(db), { create: true });
  console.log(JSON.stringify({ applied: true, columnsAdded }));
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
