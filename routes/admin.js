const router = require('express').Router();
const { requireLogin, requireAdmin } = require('../middleware/auth');
const { getPool, sql } = require('../db');
const { notifyOrderShipped } = require('../powerAutomate');
const upload = require('../middleware/upload');
const fs = require('fs');
const path = require('path');

// All admin routes require login + admin role
router.use(requireLogin, requireAdmin);

// ── Dashboard ────────────────────────────────────
router.get('/', async (req, res) => {
  try {
    const pool = await getPool();

    const stats = await pool.request().query(`
      SELECT
        (SELECT COUNT(*) FROM Products WHERE is_active = 1) AS total_products,
        (SELECT COUNT(*) FROM Users WHERE role = 'client') AS total_clients,
        (SELECT COUNT(*) FROM Orders) AS total_orders,
        (SELECT COUNT(*) FROM Orders WHERE status = 'pending') AS pending_orders,
        (SELECT ISNULL(SUM(total_amount), 0) FROM Orders WHERE status IN ('delivered', 'shipped')) AS total_revenue
    `);

    const recentOrders = await pool.request().query(`
      SELECT TOP 5
        o.order_id,
        ISNULL(u.first_name + ' ' + u.last_name, 'Unknown') AS customer_name,
        o.order_date, o.total_amount, o.status
      FROM Orders o
      LEFT JOIN Users u ON o.user_id = u.user_id
      ORDER BY o.order_id DESC
    `);

    const lowStock = await pool.request().query(`
      SELECT product_name, stock_quantity
      FROM Products
      WHERE stock_quantity < 5 AND is_active = 1
      ORDER BY stock_quantity
    `);

    delete req.session.justLoggedIn;

    res.render('admin/dashboard', {
      stats: stats.recordset[0],
      recentOrders: recentOrders.recordset,
      lowStock: lowStock.recordset,
    });
  } catch (err) {
    console.error('Dashboard error:', err);
    res.status(500).send('Server error');
  }
});

// ── Low Stock ─────────────────────────────────────
router.get('/low-stock', async (req, res) => {
  try {
    const pool = await getPool();
    const lowStock = await pool.request().query(`
      SELECT product_id, product_name, stock_quantity
      FROM Products
      WHERE stock_quantity < 5 AND is_active = 1
      ORDER BY stock_quantity
    `);
    res.render('admin/low-stock', { lowStock: lowStock.recordset });
  } catch (err) {
    console.error('Low stock error:', err);
    res.status(500).send('Server error');
  }
});

// ── Products — list by category ──────────────────
router.get('/products', async (req, res) => {
  try {
    const pool = await getPool();
    const filterCat = req.query.category || null;
    const searchQ = req.query.q || null;

    let query = `
      SELECT p.product_id, p.product_name, p.description, p.image_url,
             c.category_name, c.category_code, c.is_accessory,
             p.cost_price, p.sell_price,
             (p.sell_price - p.cost_price) AS profit_margin,
             p.stock_quantity, p.is_active
      FROM Products p
      JOIN Categories c ON p.category_code = c.category_code
      WHERE 1=1
    `;
    if (filterCat) query += ` AND p.category_code = @cat`;
    if (searchQ) query += ` AND (p.product_name LIKE @q OR p.description LIKE @q)`;
    query += ` ORDER BY c.is_accessory, c.category_name, p.product_name`;

    const request = pool.request();
    if (filterCat) request.input('cat', sql.NVarChar, filterCat);
    if (searchQ) request.input('q', sql.NVarChar, `%${searchQ}%`);
    const products = await request.query(query);

    const categories = await pool.request().query(
      `SELECT category_code, category_name, is_accessory FROM Categories ORDER BY is_accessory, category_name`
    );

    res.render('admin/products', {
      products: products.recordset,
      categories: categories.recordset,
      filterCat,
      searchQ,
    });
  } catch (err) {
    console.error('Products error:', err);
    res.status(500).send('Server error');
  }
});

// ── Products — client view preview (admin, read-only) ──
router.get('/products/preview', async (req, res) => {
  try {
    const pool = await getPool();
    const filterCat = req.query.category || null;
    const searchQ = req.query.q || null;
    const sort = req.query.sort || null;

    let query = `
      SELECT p.product_id, p.product_name, p.description, p.image_url,
             c.category_name, c.category_code, c.is_accessory,
             p.sell_price, p.stock_quantity
      FROM Products p
      JOIN Categories c ON p.category_code = c.category_code
      WHERE p.is_active = 1
    `;
    if (filterCat) query += ` AND p.category_code = @cat`;
    if (searchQ) query += ` AND (p.product_name LIKE @q OR p.description LIKE @q)`;

    switch (sort) {
      case 'price_asc':  query += ` ORDER BY p.sell_price ASC`; break;
      case 'price_desc': query += ` ORDER BY p.sell_price DESC`; break;
      case 'name_asc':   query += ` ORDER BY p.product_name ASC`; break;
      case 'name_desc':  query += ` ORDER BY p.product_name DESC`; break;
      default:           query += ` ORDER BY c.is_accessory, c.category_name, p.product_name`;
    }

    const request = pool.request();
    if (filterCat) request.input('cat', sql.NVarChar, filterCat);
    if (searchQ) request.input('q', sql.NVarChar, `%${searchQ}%`);
    const products = await request.query(query);

    const categories = await pool.request().query(
      `SELECT category_code, category_name, is_accessory FROM Categories ORDER BY is_accessory, category_name`
    );

    res.render('client/catalog', {
      products: products.recordset,
      categories: categories.recordset,
      filterCat,
      justLoggedIn: false,
      sort,
      previewMode: true,
    });
  } catch (err) {
    console.error('Admin preview error:', err);
    res.status(500).send('Server error');
  }
});

// ── Product detail — client view preview (admin, read-only) ──
router.get('/products/preview/:id', async (req, res) => {
  try {
    const pool = await getPool();
    const result = await pool.request()
      .input('id', sql.Int, req.params.id)
      .query(`
        SELECT p.product_id, p.product_name, p.description, p.image_url,
               c.category_name, c.category_code, c.is_accessory,
               p.sell_price, p.stock_quantity
        FROM Products p
        JOIN Categories c ON p.category_code = c.category_code
        WHERE p.product_id = @id AND p.is_active = 1
      `);

    const product = result.recordset[0];
    if (!product) return res.redirect('/admin/products/preview');

    res.render('client/product-detail', { product, previewMode: true });
  } catch (err) {
    console.error('Admin preview detail error:', err);
    res.status(500).send('Server error');
  }
});

// ── Products — add form ──────────────────────────
router.get('/products/add', async (req, res) => {
  try {
    const pool = await getPool();
    const categories = await pool.request().query(
      `SELECT category_code, category_name, is_accessory FROM Categories ORDER BY is_accessory, category_name`
    );
    res.render('admin/product-form', {
      product: null,
      categories: categories.recordset,
      error: null,
    });
  } catch (err) {
    console.error(err);
    res.status(500).send('Server error');
  }
});

// ── Products — create ────────────────────────────
router.post('/products/add', upload.single('image_file'), async (req, res) => {
  const { product_name, description, category_code, cost_price, sell_price, stock_quantity, image_url } = req.body;
  const resolvedImage = req.file ? '/uploads/products/' + req.file.filename : (image_url || null);
  try {
    const pool = await getPool();
    await pool.request()
      .input('name', sql.NVarChar, product_name)
      .input('desc', sql.NVarChar, description || null)
      .input('cat', sql.NVarChar, category_code)
      .input('cost', sql.Decimal(10, 2), cost_price)
      .input('sell', sql.Decimal(10, 2), sell_price)
      .input('stock', sql.Int, stock_quantity || 0)
      .input('image', sql.NVarChar, resolvedImage)
      .query(`
        INSERT INTO Products (product_name, description, category_code, cost_price, sell_price, stock_quantity, image_url)
        VALUES (@name, @desc, @cat, @cost, @sell, @stock, @image)
      `);
    res.redirect('/admin/products');
  } catch (err) {
    console.error('Add product error:', err);
    const pool = await getPool();
    const categories = await pool.request().query(
      `SELECT category_code, category_name FROM Categories ORDER BY is_accessory, category_name`
    );
    res.render('admin/product-form', {
      product: req.body, categories: categories.recordset,
      error: 'Failed to add product. Check your inputs.',
    });
  }
});

// ── Products — edit form ─────────────────────────
router.get('/products/edit/:id', async (req, res) => {
  try {
    const pool = await getPool();
    const product = await pool.request()
      .input('id', sql.Int, req.params.id)
      .query('SELECT * FROM Products WHERE product_id = @id');

    if (!product.recordset[0]) return res.redirect('/admin/products');

    const categories = await pool.request().query(
      `SELECT category_code, category_name, is_accessory FROM Categories ORDER BY is_accessory, category_name`
    );
    res.render('admin/product-form', {
      product: product.recordset[0],
      categories: categories.recordset,
      error: null,
    });
  } catch (err) {
    console.error(err);
    res.status(500).send('Server error');
  }
});

// ── Products — update ────────────────────────────
router.post('/products/edit/:id', upload.single('image_file'), async (req, res) => {
  const { product_name, description, category_code, cost_price, sell_price, stock_quantity, is_active, image_url } = req.body;
  try {
    const pool = await getPool();

    // Find current image so we know whether to keep it or clean up an old upload
    const existing = await pool.request()
      .input('id', sql.Int, req.params.id)
      .query('SELECT image_url FROM Products WHERE product_id = @id');
    const oldImage = existing.recordset[0] ? existing.recordset[0].image_url : null;

    let resolvedImage;
    if (req.file) {
      resolvedImage = '/uploads/products/' + req.file.filename;
    } else if (image_url && image_url.trim()) {
      resolvedImage = image_url.trim();
    } else {
      resolvedImage = oldImage || null; // nothing new submitted — keep what was there
    }

    // If we replaced a previously-uploaded (local) file with something new, delete the old file
    if (oldImage && oldImage.startsWith('/uploads/products/') && oldImage !== resolvedImage) {
      const oldPath = path.join(__dirname, '..', 'public', oldImage);
      fs.unlink(oldPath, () => {}); // best-effort, ignore errors
    }

    await pool.request()
      .input('id', sql.Int, req.params.id)
      .input('name', sql.NVarChar, product_name)
      .input('desc', sql.NVarChar, description || null)
      .input('cat', sql.NVarChar, category_code)
      .input('cost', sql.Decimal(10, 2), cost_price)
      .input('sell', sql.Decimal(10, 2), sell_price)
      .input('stock', sql.Int, stock_quantity)
      .input('active', sql.Bit, is_active === 'on' || is_active === '1' ? 1 : 0)
      .input('image', sql.NVarChar, resolvedImage)
      .query(`
        UPDATE Products SET
          product_name = @name, description = @desc, category_code = @cat,
          cost_price = @cost, sell_price = @sell, stock_quantity = @stock,
          is_active = @active, image_url = @image, updated_at = GETUTCDATE()
        WHERE product_id = @id
      `);
    res.redirect('/admin/products');
  } catch (err) {
    console.error('Edit product error:', err);
    res.redirect('/admin/products');
  }
});

// ── Products — delete (soft) ─────────────────────
router.post('/products/delete/:id', async (req, res) => {
  try {
    const pool = await getPool();
    await pool.request()
      .input('id', sql.Int, req.params.id)
      .query(`UPDATE Products SET is_active = 0, updated_at = GETUTCDATE() WHERE product_id = @id`);
    res.redirect('/admin/products');
  } catch (err) {
    console.error('Delete error:', err);
    res.redirect('/admin/products');
  }
});

// ── Orders — list ────────────────────────────────
router.get('/orders', async (req, res) => {
  try {
    const pool = await getPool();
    const filterStatus = req.query.status || null;

    let query = `
      SELECT o.order_id, ISNULL(u.first_name + ' ' + u.last_name, 'Unknown') AS customer_name,
             u.email, o.order_date, o.total_amount, o.status
      FROM Orders o
      LEFT JOIN Users u ON o.user_id = u.user_id
    `;
    if (filterStatus) query += ` WHERE o.status = @status`;
    query += ` ORDER BY o.order_date DESC`;

    const request = pool.request();
    if (filterStatus) request.input('status', sql.NVarChar, filterStatus);
    const orders = await request.query(query);

    res.render('admin/orders', {
      orders: orders.recordset,
      filterStatus,
    });
  } catch (err) {
    console.error('Orders error:', err);
    res.status(500).send('Server error');
  }
});

// ── Orders — detail ──────────────────────────────
router.get('/orders/:id', async (req, res) => {
  try {
    const pool = await getPool();
    const order = await pool.request()
      .input('id', sql.Int, req.params.id)
      .query(`
        SELECT o.*, ISNULL(u.first_name + ' ' + u.last_name, 'Unknown') AS customer_name, u.email
        FROM Orders o LEFT JOIN Users u ON o.user_id = u.user_id
        WHERE o.order_id = @id
      `);

    if (!order.recordset[0]) return res.redirect('/admin/orders');

    const items = await pool.request()
      .input('id', sql.Int, req.params.id)
      .query(`
        SELECT oi.*, p.product_name, c.category_name
        FROM Order_Items oi
        JOIN Products p ON oi.product_id = p.product_id
        JOIN Categories c ON p.category_code = c.category_code
        WHERE oi.order_id = @id
      `);

    res.render('admin/order-detail', {
      order: order.recordset[0],
      items: items.recordset,
    });
  } catch (err) {
    console.error(err);
    res.status(500).send('Server error');
  }
});

// ── Orders — update status ───────────────────────
router.post('/orders/:id/status', async (req, res) => {
  try {
    const pool = await getPool();
    const newStatus = req.body.status;

    // Get the current order + user info (need for emails and points)
    const orderResult = await pool.request()
      .input('id', sql.Int, req.params.id)
      .query(`
        SELECT o.user_id, o.status, o.points_earned,
               o.shipping_address, o.shipping_city, o.shipping_country,
               u.email, u.first_name
        FROM Orders o
        JOIN Users u ON o.user_id = u.user_id
        WHERE o.order_id = @id
      `);

    const order = orderResult.recordset[0];
    if (!order) return res.redirect('/admin/orders');

    const oldStatus = order.status;

    // Update the order status
    await pool.request()
      .input('id', sql.Int, req.params.id)
      .input('status', sql.NVarChar, newStatus)
      .query(`UPDATE Orders SET status = @status, updated_at = GETUTCDATE() WHERE order_id = @id`);

    // Award points when status changes TO "delivered"
    if (newStatus === 'delivered' && oldStatus !== 'delivered') {
      await pool.request()
        .input('uid', sql.Int, order.user_id)
        .input('pts', sql.Int, order.points_earned)
        .query('UPDATE Users SET loyalty_points = loyalty_points + @pts WHERE user_id = @uid');
    }

    // Remove points if status changes FROM "delivered" to something else
    if (oldStatus === 'delivered' && newStatus !== 'delivered') {
      await pool.request()
        .input('uid', sql.Int, order.user_id)
        .input('pts', sql.Int, order.points_earned)
        .query('UPDATE Users SET loyalty_points = CASE WHEN loyalty_points - @pts < 0 THEN 0 ELSE loyalty_points - @pts END WHERE user_id = @uid');
    }

    // Notify client via Power Automate when status changes TO "shipped"
    if (newStatus === 'shipped' && oldStatus !== 'shipped') {
      notifyOrderShipped({
        to: order.email,
        firstName: order.first_name,
        orderId: req.params.id,
        shippingAddress: order.shipping_address || '',
        shippingCity: order.shipping_city || '',
        shippingCountry: order.shipping_country || '',
      });
    }

    res.redirect('/admin/orders/' + req.params.id);
  } catch (err) {
    console.error(err);
    res.redirect('/admin/orders');
  }
});

// ── Users — list ─────────────────────────────────
router.get('/users', async (req, res) => {
  try {
    const pool = await getPool();
    const users = await pool.request().query(`
      SELECT user_id, first_name, last_name, email, role, loyalty_points, created_at
      FROM Users ORDER BY role, first_name
    `);
    res.render('admin/users', { users: users.recordset });
  } catch (err) {
    console.error(err);
    res.status(500).send('Server error');
  }
});

// ── Handle upload errors (wrong file type, too large) gracefully ──
router.use((err, req, res, next) => {
  if (err && err.message && (err.message.includes('Only image files') || err.code === 'LIMIT_FILE_SIZE')) {
    return res.status(400).send(
      err.code === 'LIMIT_FILE_SIZE'
        ? 'Image too large — max size is 5MB. Go back and try a smaller file.'
        : err.message
    );
  }
  next(err);
});

module.exports = router;
