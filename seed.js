require('dotenv').config();
const bcrypt = require('bcrypt');
const { getPool, sql } = require('./db');

const USERS = [
  { first_name: 'Admin', last_name: 'User', email: 'admin@musicshop.com', password: 'admin123', role: 'admin' },
  { first_name: 'Sarah', last_name: 'Hassan', email: 'sarah@email.com', password: 'sarah123', role: 'client' },
];

async function seed() {
  const pool = await getPool();
  for (const u of USERS) {
    const hash = await bcrypt.hash(u.password, 12);
    await pool.request()
      .input('first_name', sql.NVarChar, u.first_name)
      .input('last_name',  sql.NVarChar, u.last_name)
      .input('email',      sql.NVarChar, u.email)
      .input('hash',       sql.NVarChar, hash)
      .input('role',       sql.NVarChar, u.role)
      .query(`
        MERGE Users AS target
        USING (SELECT @email AS email) AS source ON target.email = source.email
        WHEN MATCHED THEN UPDATE SET password_hash = @hash, role = @role, updated_at = GETUTCDATE()
        WHEN NOT MATCHED THEN INSERT (first_name, last_name, email, password_hash, role)
          VALUES (@first_name, @last_name, @email, @hash, @role);
      `);
    console.log(`✓ ${u.role} seeded → ${u.email} / ${u.password}`);
  }
  console.log('\nDone. Run: npm start');
  process.exit(0);
}

seed().catch((err) => { console.error('Seed failed:', err.message); process.exit(1); });
