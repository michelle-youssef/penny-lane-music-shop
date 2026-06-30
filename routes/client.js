const router = require('express').Router();
const { requireLogin, requireClient } = require('../middleware/auth');
const { getPool, sql } = require('../db');
const { notifyOrderConfirmation, notifyAdminNewOrder } = require('../powerAutomate');

// ── Catalog — all products or by category ────────
router.get('/', async (req, res) => {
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

    // Sorting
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

    const justLoggedIn = !!req.session.justLoggedIn;
    delete req.session.justLoggedIn;

    res.render('client/catalog', {
      products: products.recordset,
      categories: categories.recordset,
      filterCat,
      justLoggedIn,
      sort,
    });
  } catch (err) {
    console.error('Catalog error:', err);
    res.status(500).send('Server error');
  }
});

// ── Product detail ───────────────────────────────
router.get('/product/:id', async (req, res) => {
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
    if (!product) return res.redirect('/client');

    res.render('client/product-detail', { product });
  } catch (err) {
    console.error('Product detail error:', err);
    res.status(500).send('Server error');
  }
});

// ── Cart — view ──────────────────────────────────
router.get('/cart', requireLogin, requireClient, async (req, res) => {
  const cart = req.session.cart || [];
  const total = cart.reduce((sum, item) => sum + item.sell_price * item.quantity, 0);
  // loyaltyPoints is already in res.locals from middleware
  res.render('client/cart', { cart, total });
});

// ── Cart — add item ──────────────────────────────
router.post('/cart/add', requireLogin, requireClient, async (req, res) => {
  const productId = parseInt(req.body.product_id);
  const qty = parseInt(req.body.quantity) || 1;

  try {
    const pool = await getPool();
    const result = await pool.request()
      .input('id', sql.Int, productId)
      .query('SELECT product_id, product_name, sell_price, stock_quantity FROM Products WHERE product_id = @id AND is_active = 1');

    const product = result.recordset[0];
    if (!product) return res.redirect('/client');

    if (!req.session.cart) req.session.cart = [];

    const existing = req.session.cart.find(i => i.product_id === productId);
    if (existing) {
      existing.quantity = Math.min(existing.quantity + qty, product.stock_quantity);
    } else {
      req.session.cart.push({
        product_id: product.product_id,
        product_name: product.product_name,
        sell_price: product.sell_price,
        quantity: Math.min(qty, product.stock_quantity),
      });
    }

    res.redirect(req.get('referer') || '/client');
  } catch (err) {
    console.error('Cart add error:', err);
    res.redirect('/client');
  }
});

// ── Cart — update quantity ───────────────────────
router.post('/cart/update', requireLogin, requireClient, (req, res) => {
  const productId = parseInt(req.body.product_id);
  const qty = parseInt(req.body.quantity);

  if (req.session.cart) {
    if (qty <= 0) {
      req.session.cart = req.session.cart.filter(i => i.product_id !== productId);
    } else {
      const item = req.session.cart.find(i => i.product_id === productId);
      if (item) item.quantity = qty;
    }
  }
  res.redirect('/client/cart');
});

// ── Cart — remove item ──────────────────────────
router.post('/cart/remove', requireLogin, requireClient, (req, res) => {
  const productId = parseInt(req.body.product_id);
  if (req.session.cart) {
    req.session.cart = req.session.cart.filter(i => i.product_id !== productId);
  }
  res.redirect('/client/cart');
});

// ── Cart — checkout ──────────────────────────────
router.post('/cart/checkout', requireLogin, requireClient, async (req, res) => {
  const cart = req.session.cart || [];
  if (cart.length === 0) return res.redirect('/client/cart');

  const { shipping_address, shipping_city, shipping_country, redeem_points } = req.body;
  const subtotal = cart.reduce((sum, item) => sum + item.sell_price * item.quantity, 0);

  try {
    const pool = await getPool();

    // Fetch current loyalty points
    const userResult = await pool.request()
      .input('uid', sql.Int, req.session.user.user_id)
      .query('SELECT loyalty_points FROM Users WHERE user_id = @uid');
    const currentPoints = userResult.recordset[0] ? userResult.recordset[0].loyalty_points : 0;

    // Calculate points redemption discount (1 point = $0.001)
    let pointsToRedeem = 0;
    let discount = 0;
    if (redeem_points && parseInt(redeem_points) > 0) {
      const requested = parseInt(redeem_points);
      // Can't redeem more than user has, and discount can't exceed subtotal
      const maxRedeemable = Math.min(currentPoints, Math.floor(subtotal / 0.001));
      pointsToRedeem = Math.min(requested, maxRedeemable);
      discount = pointsToRedeem * 0.001;
    }

    const total = Math.max(subtotal - discount, 0);

    // Points are NOT earned at checkout — they are awarded when admin sets status to "delivered"
    // We store how many points WILL be earned so the customer can see a preview
    const pointsWillEarn = Math.floor(total * 10);

    // Create order
    const orderResult = await pool.request()
      .input('user_id', sql.Int, req.session.user.user_id)
      .input('total', sql.Decimal(10, 2), total)
      .input('address', sql.NVarChar, shipping_address || null)
      .input('city', sql.NVarChar, shipping_city || null)
      .input('country', sql.NVarChar, shipping_country || null)
      .input('points_earned', sql.Int, pointsWillEarn)
      .input('points_redeemed', sql.Int, pointsToRedeem)
      .input('discount', sql.Decimal(10, 2), discount)
      .query(`
        INSERT INTO Orders (user_id, total_amount, shipping_address, shipping_city, shipping_country,
                            points_earned, points_redeemed, loyalty_discount)
        OUTPUT INSERTED.order_id
        VALUES (@user_id, @total, @address, @city, @country,
                @points_earned, @points_redeemed, @discount)
      `);

    const orderId = orderResult.recordset[0].order_id;

    // Insert order items + update stock
    for (const item of cart) {
      await pool.request()
        .input('order_id', sql.Int, orderId)
        .input('product_id', sql.Int, item.product_id)
        .input('qty', sql.Int, item.quantity)
        .input('price', sql.Decimal(10, 2), item.sell_price)
        .query(`
          INSERT INTO Order_Items (order_id, product_id, quantity, unit_price)
          VALUES (@order_id, @product_id, @qty, @price);
          UPDATE Products SET stock_quantity = stock_quantity - @qty WHERE product_id = @product_id;
        `);
    }

    // Only subtract redeemed points now — earned points are added when admin marks "delivered"
    if (pointsToRedeem > 0) {
      await pool.request()
        .input('uid', sql.Int, req.session.user.user_id)
        .input('pts', sql.Int, pointsToRedeem)
        .query('UPDATE Users SET loyalty_points = loyalty_points - @pts WHERE user_id = @uid');
    }

    // Notify client + admin via Power Automate (non-blocking — don't let a
    // failed notification break checkout)
    const orderDate = new Date().toLocaleDateString();

    notifyOrderConfirmation({
      to: req.session.user.email,
      firstName: req.session.user.first_name,
      orderId,
      orderDate,
      cart,
      subtotal,
      discount,
      total,
      pointsEarned: pointsWillEarn,
      pointsRedeemed: pointsToRedeem,
      shippingAddress: shipping_address || '',
      shippingCity: shipping_city || '',
      shippingCountry: shipping_country || '',
    });

    notifyAdminNewOrder({
      orderId,
      orderDate,
      customerName: `${req.session.user.first_name} ${req.session.user.last_name || ''}`.trim(),
      customerEmail: req.session.user.email,
      cart,
      total,
      shippingAddress: shipping_address || '',
      shippingCity: shipping_city || '',
      shippingCountry: shipping_country || '',
    });

    // Clear cart
    req.session.cart = [];
    res.redirect('/client/orders/' + orderId);
  } catch (err) {
    console.error('Checkout error:', err);
    res.redirect('/client/cart');
  }
});

// ── Orders — history ─────────────────────────────
router.get('/orders', requireLogin, requireClient, async (req, res) => {
  try {
    const pool = await getPool();
    const orders = await pool.request()
      .input('uid', sql.Int, req.session.user.user_id)
      .query(`
        SELECT order_id, order_date, status, total_amount
        FROM Orders WHERE user_id = @uid
        ORDER BY order_date DESC
      `);
    res.render('client/orders', { orders: orders.recordset });
  } catch (err) {
    console.error(err);
    res.status(500).send('Server error');
  }
});

// ── Orders — detail ──────────────────────────────
router.get('/orders/:id', requireLogin, requireClient, async (req, res) => {
  try {
    const pool = await getPool();
    const order = await pool.request()
      .input('id', sql.Int, req.params.id)
      .input('uid', sql.Int, req.session.user.user_id)
      .query('SELECT * FROM Orders WHERE order_id = @id AND user_id = @uid');

    if (!order.recordset[0]) return res.redirect('/client/orders');

    const items = await pool.request()
      .input('id', sql.Int, req.params.id)
      .query(`
        SELECT oi.*, p.product_name, c.category_name
        FROM Order_Items oi
        JOIN Products p ON oi.product_id = p.product_id
        JOIN Categories c ON p.category_code = c.category_code
        WHERE oi.order_id = @id
      `);

    res.render('client/order-detail', {
      order: order.recordset[0],
      items: items.recordset,
    });
  } catch (err) {
    console.error(err);
    res.status(500).send('Server error');
  }
});

// ── Profile — view ───────────────────────────────
router.get('/profile', requireLogin, requireClient, async (req, res) => {
  try {
    const pool = await getPool();
    const result = await pool.request()
      .input('uid', sql.Int, req.session.user.user_id)
      .query('SELECT * FROM Users WHERE user_id = @uid');

    res.render('client/profile', {
      profile: result.recordset[0],
      success: req.query.success || null,
    });
  } catch (err) {
    console.error(err);
    res.status(500).send('Server error');
  }
});

// ── Profile — update ─────────────────────────────
router.post('/profile', requireLogin, requireClient, async (req, res) => {
  const { first_name, last_name, phone, address, city, country } = req.body;
  try {
    const pool = await getPool();
    await pool.request()
      .input('uid', sql.Int, req.session.user.user_id)
      .input('first', sql.NVarChar, first_name)
      .input('last', sql.NVarChar, last_name)
      .input('phone', sql.NVarChar, phone || null)
      .input('address', sql.NVarChar, address || null)
      .input('city', sql.NVarChar, city || null)
      .input('country', sql.NVarChar, country || null)
      .query(`
        UPDATE Users SET first_name=@first, last_name=@last, phone=@phone,
          address=@address, city=@city, country=@country, updated_at=GETUTCDATE()
        WHERE user_id=@uid
      `);

    // Update session name
    req.session.user.first_name = first_name;
    req.session.user.last_name = last_name;

    res.redirect('/client/profile?success=1');
  } catch (err) {
    console.error(err);
    res.redirect('/client/profile');
  }
});

module.exports = router;
