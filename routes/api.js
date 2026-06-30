const router = require('express').Router();
const { getPool, sql } = require('../db');

// ── API Key check middleware ──────────────────────
// Copilot Studio will send this key in a header on every request.
// Set COPILOT_API_KEY in your Azure App Service environment variables.
function requireApiKey(req, res, next) {
  const key = req.headers['x-api-key'];
  if (!key || key !== process.env.COPILOT_API_KEY) {
    return res.status(401).json({ success: false, error: 'Unauthorized: missing or invalid API key' });
  }
  next();
}

router.use(requireApiKey);

// ── TOOL: List Products ───────────────────────────
// GET /api/products?category=STR&active=1
router.get('/products', async (req, res) => {
  const { category, active } = req.query;
  try {
    const pool = await getPool();
    let query = `
      SELECT p.product_id, p.product_name, p.description,
             c.category_name, p.category_code,
             p.cost_price, p.sell_price, p.stock_quantity, p.is_active
      FROM Products p
      JOIN Categories c ON p.category_code = c.category_code
      WHERE 1=1
    `;
    const request = pool.request();
    if (category) {
      query += ` AND p.category_code = @cat`;
      request.input('cat', sql.NVarChar, category);
    }
    if (active !== undefined) {
      query += ` AND p.is_active = @active`;
      request.input('active', sql.Bit, active === '1' || active === 'true' ? 1 : 0);
    }
    query += ` ORDER BY p.product_name`;
    const result = await request.query(query);
    res.json({ success: true, count: result.recordset.length, products: result.recordset });
  } catch (err) {
    console.error('API List products error:', err);
    res.status(500).json({ success: false, error: 'Failed to list products: ' + err.message });
  }
});

// ── TOOL: Low Stock Report ────────────────────────
// GET /api/products/low-stock?threshold=5
router.get('/products/low-stock', async (req, res) => {
  const threshold = parseInt(req.query.threshold) || 5;
  try {
    const pool = await getPool();
    const result = await pool.request()
      .input('threshold', sql.Int, threshold)
      .query(`
        SELECT p.product_id, p.product_name, p.category_code,
               c.category_name, p.stock_quantity, p.sell_price
        FROM Products p
        JOIN Categories c ON p.category_code = c.category_code
        WHERE p.stock_quantity < @threshold AND p.is_active = 1
        ORDER BY p.stock_quantity ASC
      `);
    res.json({ success: true, threshold, count: result.recordset.length, products: result.recordset });
  } catch (err) {
    console.error('API Low stock error:', err);
    res.status(500).json({ success: false, error: 'Failed to get low stock: ' + err.message });
  }
});

// ── TOOL: Get Single Product ──────────────────────
// GET /api/products/:id
router.get('/products/:id', async (req, res) => {
  try {
    const pool = await getPool();
    const result = await pool.request()
      .input('id', sql.Int, req.params.id)
      .query(`
        SELECT p.product_id, p.product_name, p.description,
               c.category_name, p.category_code,
               p.cost_price, p.sell_price, p.stock_quantity, p.is_active
        FROM Products p
        JOIN Categories c ON p.category_code = c.category_code
        WHERE p.product_id = @id
      `);
    if (!result.recordset[0]) {
      return res.status(404).json({ success: false, error: `No product found with id ${req.params.id}` });
    }
    res.json({ success: true, product: result.recordset[0] });
  } catch (err) {
    console.error('API Get product error:', err);
    res.status(500).json({ success: false, error: 'Failed to get product: ' + err.message });
  }
});

// ── TOOL 1: Add Product ───────────────────────────
// POST /api/products/add
router.post('/products/add', async (req, res) => {
  const { product_name, description, category_code, cost_price, sell_price, stock_quantity } = req.body;

  if (!product_name || !category_code || cost_price == null || sell_price == null) {
    return res.status(400).json({
      success: false,
      error: 'Missing required fields: product_name, category_code, cost_price, sell_price are required',
    });
  }

  try {
    const pool = await getPool();
    const result = await pool.request()
      .input('name', sql.NVarChar, product_name)
      .input('desc', sql.NVarChar, description || null)
      .input('cat', sql.NVarChar, category_code)
      .input('cost', sql.Decimal(10, 2), cost_price)
      .input('sell', sql.Decimal(10, 2), sell_price)
      .input('stock', sql.Int, stock_quantity || 0)
      .query(`
        INSERT INTO Products (product_name, description, category_code, cost_price, sell_price, stock_quantity)
        OUTPUT INSERTED.product_id
        VALUES (@name, @desc, @cat, @cost, @sell, @stock)
      `);

    res.json({
      success: true,
      message: `Product "${product_name}" added successfully.`,
      product_id: result.recordset[0].product_id,
    });
  } catch (err) {
    console.error('API Add product error:', err);
    res.status(500).json({ success: false, error: 'Failed to add product: ' + err.message });
  }
});

// ── TOOL 2: Update Product / Stock ────────────────
// PUT /api/products/update/:id
// All fields optional except id — only updates fields that are provided.
router.put('/products/update/:id', async (req, res) => {
  const { product_name, description, category_code, cost_price, sell_price, stock_quantity, is_active } = req.body;
  const id = req.params.id;

  try {
    const pool = await getPool();

    // Fetch current product first so partial updates don't wipe other fields
    const existing = await pool.request()
      .input('id', sql.Int, id)
      .query('SELECT * FROM Products WHERE product_id = @id');

    const current = existing.recordset[0];
    if (!current) {
      return res.status(404).json({ success: false, error: `No product found with id ${id}` });
    }

    await pool.request()
      .input('id', sql.Int, id)
      .input('name', sql.NVarChar, product_name ?? current.product_name)
      .input('desc', sql.NVarChar, description ?? current.description)
      .input('cat', sql.NVarChar, category_code ?? current.category_code)
      .input('cost', sql.Decimal(10, 2), cost_price ?? current.cost_price)
      .input('sell', sql.Decimal(10, 2), sell_price ?? current.sell_price)
      .input('stock', sql.Int, stock_quantity ?? current.stock_quantity)
      .input('active', sql.Bit, is_active ?? current.is_active)
      .query(`
        UPDATE Products SET
          product_name = @name, description = @desc, category_code = @cat,
          cost_price = @cost, sell_price = @sell, stock_quantity = @stock,
          is_active = @active, updated_at = GETUTCDATE()
        WHERE product_id = @id
      `);

    res.json({ success: true, message: `Product ${id} updated successfully.` });
  } catch (err) {
    console.error('API Update product error:', err);
    res.status(500).json({ success: false, error: 'Failed to update product: ' + err.message });
  }
});

// ── TOOL 3: Delete Product (soft delete) ──────────
// DELETE /api/products/delete/:id
router.delete('/products/delete/:id', async (req, res) => {
  const id = req.params.id;
  try {
    const pool = await getPool();

    const existing = await pool.request()
      .input('id', sql.Int, id)
      .query('SELECT product_name FROM Products WHERE product_id = @id');

    if (!existing.recordset[0]) {
      return res.status(404).json({ success: false, error: `No product found with id ${id}` });
    }

    await pool.request()
      .input('id', sql.Int, id)
      .query(`UPDATE Products SET is_active = 0, updated_at = GETUTCDATE() WHERE product_id = @id`);

    res.json({
      success: true,
      message: `Product "${existing.recordset[0].product_name}" (id ${id}) was deactivated successfully.`,
    });
  } catch (err) {
    console.error('API Delete product error:', err);
    res.status(500).json({ success: false, error: 'Failed to delete product: ' + err.message });
  }
});

module.exports = router;
