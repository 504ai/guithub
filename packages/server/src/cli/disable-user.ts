/**
 * Removes a member's access, from a shell on the server — for someone who has left,
 * or whose password got out.
 *
 *   docker compose exec guithub npm run disable-user -- --username alice
 *
 * The account and its history stay. To let the person back in, issue them a reset link.
 */
import { join, resolve } from 'node:path';
import { openDatabase } from '../db.js';
import { disableUser, findUserByUsername } from '../auth.js';
import { soleManagerBands } from '../bands.js';

const index = process.argv.indexOf('--username');
const username = index >= 0 ? process.argv[index + 1] : undefined;
if (!username) {
  console.error('disable-user: usage: disable-user --username <name>');
  process.exit(1);
}

const dataDir = resolve(process.env['GUITHUB_DATA_DIR'] ?? './data');
const db = openDatabase(join(dataDir, 'guithub.db'));
try {
  const user = findUserByUsername(db, username);
  if (!user) {
    console.error(`disable-user: no user named "${username}"`);
    process.exitCode = 1;
  } else {
    disableUser(db, user.id);
    console.log(`Disabled "${user.username}" and signed out all of their sessions.`);
    const orphaned = soleManagerBands(db, user.id);
    if (orphaned.length > 0) {
      console.warn(
        `Warning: "${user.username}" was the only manager of: ${orphaned.map(band => band.slug).join(', ')}.` +
          ' Nobody can manage those bands until they are re-enabled.'
      );
    }
  }
} finally {
  db.close();
}
