const express = require('express');
const mysql = require('mysql2/promise');
require('dotenv').config();
const bcrypt = require('bcryptjs');
const session = require('express-session');
const cors = require('cors');
const path = require('path');
const bodyParser = require('body-parser');
const fs = require('fs');

const app = express();
// Backend folder points to root, Frontend folder has public and Assets
const projectRoot = path.join(__dirname, '..');
const frontendRoot = path.join(projectRoot, 'Frontend');
const PORT = process.env.PORT || 3000;

// Middleware - FIXED CORS configuration
app.use(cors({
    origin: [
        'http://localhost:3000',
        'http://127.0.0.1:3000',
        'http://localhost:5500',
        'http://127.0.0.1:5500'
    ],
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization']
}));

app.use(bodyParser.json({ limit: '10mb' }));
app.use(bodyParser.urlencoded({ extended: true, limit: '10mb' }));
app.use(express.static(path.join(frontendRoot, 'public')));
app.use('/assets', express.static(path.join(frontendRoot, 'Assets')));

// Session middleware
app.use(session({
    secret: 'aperatnapura-secret-key-2024',
    resave: false,
    saveUninitialized: false,
    cookie: { 
        secure: false, 
        maxAge: 24 * 60 * 60 * 1000,
        httpOnly: true
    }
}));

// MySQL Database Connection (use environment variables)
const pool = mysql.createPool({
    host: process.env.MYSQL_HOST || 'localhost',
    user: process.env.MYSQL_USER || 'root',
    password: process.env.MYSQL_PASSWORD || '',
    database: process.env.MYSQL_DATABASE || 'aperatnapura_db',
    port: process.env.MYSQL_PORT ? Number(process.env.MYSQL_PORT) : 3306,
    ssl: process.env.MYSQL_SSL ? { rejectUnauthorized: false } : undefined,
    waitForConnections: true,
    connectionLimit: process.env.DB_CONNECTION_LIMIT ? Number(process.env.DB_CONNECTION_LIMIT) : 10,
    queueLimit: 0
});

console.log('✅ MySQL connection pool configured');

// Initialize database tables - FIXED VERSION
async function initializeDatabase() {
    try {
        let connection;
        try {
            connection = await pool.getConnection();
            console.log('✅ Connected to MySQL database');
        } catch (connErr) {
            console.error('❌ Failed to get DB connection from pool:');
            console.error(connErr);
            throw connErr;
        }
        
        // Create database if not exists
        await connection.query('CREATE DATABASE IF NOT EXISTS aperatnapura_db');
        await connection.query('USE aperatnapura_db');
        
        // Create users table
        await connection.query(`
            CREATE TABLE IF NOT EXISTS users (
                id INT AUTO_INCREMENT PRIMARY KEY,
                name VARCHAR(255) NOT NULL,
                email VARCHAR(255) UNIQUE NOT NULL,
                phone VARCHAR(20),
                password VARCHAR(255) NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        `);
        
        // Create listings table - FIXED with all required columns (including pending and rejected statuses)
        await connection.query(`
            CREATE TABLE IF NOT EXISTS listings (
                id INT AUTO_INCREMENT PRIMARY KEY,
                title VARCHAR(255) NOT NULL,
                description TEXT,
                price DECIMAL(10,2),
                category VARCHAR(100),
                location VARCHAR(255),
                user_id INT,
                image_url VARCHAR(500),
                tags VARCHAR(500),
                phone_number VARCHAR(20),
                whatsapp_link VARCHAR(255),
                status ENUM('pending', 'active', 'inactive', 'rejected') DEFAULT 'pending',
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
            )
        `);

        // Check if we have any users, if not create a sample user
        const [users] = await connection.query('SELECT COUNT(*) as count FROM users');
        if (users[0].count === 0) {
            const hashedPassword = await bcrypt.hash('password123', 10);
            await connection.execute(
                'INSERT INTO users (name, email, phone, password) VALUES (?, ?, ?, ?)',
                ['Test User', 'test@example.com', '+94123456789', hashedPassword]
            );
            console.log('✅ Sample user created: test@example.com / password123');
        }

        // Drop existing listings and recreate with new structure
        await connection.query('DROP TABLE IF EXISTS listings');
        
        // Recreate listings table with correct structure (including pending and rejected statuses)
        await connection.query(`
            CREATE TABLE listings (
                id INT AUTO_INCREMENT PRIMARY KEY,
                title VARCHAR(255) NOT NULL,
                description TEXT,
                price DECIMAL(10,2),
                category VARCHAR(100),
                location VARCHAR(255),
                user_id INT,
                image_url VARCHAR(500),
                tags VARCHAR(500),
                phone_number VARCHAR(20),
                whatsapp_link VARCHAR(255),
                status ENUM('pending', 'active', 'inactive', 'rejected') DEFAULT 'pending',
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
            )
        `);

        // Insert sample listings (include image_url)
        await connection.query(`
            INSERT INTO listings (title, description, price, category, location, user_id, tags, phone_number, status, image_url) VALUES
            ('3 Bedroom House in Ratnapura Town', 'Beautiful 3 bedroom house with garden', 8500000.00, 'houseSale', 'Ratnapura Town', 1, 'house,property,3bedroom', '+94711234567', 'active', '/logo.png'),
            ('Toyota Aqua 2015 Hybrid', 'Well maintained hybrid car', 4200000.00, 'buyVehicle', 'Pelmadulla', 1, 'car,toyota,hybrid', '+94717654321', 'active', '/logo.png'),
            ('Custom Birthday Cakes', 'Delicious custom cakes for all occasions', 1500.00, 'cakeShops', 'Kuruwita', 1, 'cakes,birthday,custom', '+94719876543', 'active', '/logo.png'),
            ('Electrician Services', 'Professional electrical work', NULL, 'electrician', 'Ratnapura', 1, 'electrician,repair,services', '+94713456789', 'active', '/logo.png')
        `);
        console.log('✅ Sample listings created with images');

        // Ensure existing listings (if any) have a default image_url so the frontend shows an image
        await connection.query("UPDATE listings SET image_url = '/logo.png' WHERE image_url IS NULL OR image_url = ''");
        
        console.log('✅ Database tables initialized successfully');
        connection.release();
    } catch (error) {
        console.error('❌ Database initialization error:');
        console.error(error);
        if (error && error.stack) console.error(error.stack);
        console.log('💡 TIP: Make sure MySQL is running and credentials are correct');
    }
}

// Authentication middleware
const requireAuth = (req, res, next) => {
    if (req.session.userId) {
        next();
    } else {
        res.status(401).json({ error: 'Authentication required' });
    }
};

async function saveListingImage(imageData, userId) {
    if (!imageData) {
        return '';
    }

    if (!imageData.startsWith('data:image')) {
        return imageData;
    }

    const matches = imageData.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);

    if (!matches || matches.length !== 3) {
        throw new Error('Invalid image format');
    }

    const mimeType = matches[1];
    let extension = mimeType.split('/')[1] || 'png';
    if (extension === 'jpeg') {
        extension = 'jpg';
    }

    const allowedExtensions = ['png', 'jpg', 'gif', 'webp'];
    if (!allowedExtensions.includes(extension)) {
        throw new Error(`Unsupported image type: ${extension}`);
    }

    const imageBuffer = Buffer.from(matches[2], 'base64');
    const listingsDir = path.join(frontendRoot, 'Assets', 'listings');
    await fs.promises.mkdir(listingsDir, { recursive: true });

    const fileName = `listing_${userId || 'guest'}_${Date.now()}_${Math.round(Math.random() * 1e9)}.${extension}`;
    const filePath = path.join(listingsDir, fileName);
    await fs.promises.writeFile(filePath, imageBuffer);

    return `/assets/listings/${fileName}`;
}

// Routes

// Serve static pages
app.get('/', (req, res) => {
    res.sendFile(path.join(frontendRoot, 'public', 'index.html'));
});

app.get('/login', (req, res) => {
    res.sendFile(path.join(frontendRoot, 'public', 'login.html'));
});

// Protected main page
app.get('/main', requireAuth, (req, res) => {
    res.sendFile(path.join(frontendRoot, 'public', 'main.html'));
});

// API Routes

// Test API endpoint
app.get('/api/test', (req, res) => {
    res.json({ 
        success: true, 
        message: 'API is working!',
        timestamp: new Date().toISOString()
    });
});

// Health check endpoint
app.get('/api/health', async (req, res) => {
    try {
        const connection = await pool.getConnection();
        const [result] = await connection.query('SELECT 1 as db_status');
        connection.release();
        
        res.json({ 
            status: 'healthy',
            database: 'connected',
            timestamp: new Date().toISOString()
        });
    } catch (error) {
        res.status(500).json({ 
            status: 'unhealthy',
            database: 'disconnected',
            error: error.message 
        });
    }
});

// Example API endpoint (uses the connection pool configured via env vars)
app.get('/api/data', async (req, res) => {
    try {
        const [rows] = await pool.query('SELECT * FROM your_table LIMIT 100');
        res.json(rows);
    } catch (error) {
        console.error('❌ /api/data error:', error);
        res.status(500).json({ error: error.message });
    }
});

// User Registration
app.post('/api/register', async (req, res) => {
    try {
        console.log('📝 Registration attempt:', req.body);
        const { name, email, phone, password } = req.body;
        
        // Validate input
        if (!name || !email || !password) {
            return res.status(400).json({ error: 'Name, email, and password are required' });
        }
        
        const connection = await pool.getConnection();
        
        // Check if user already exists
        const [existingUsers] = await connection.execute(
            'SELECT id FROM users WHERE email = ?',
            [email]
        );
        
        if (existingUsers.length > 0) {
            connection.release();
            return res.status(400).json({ error: 'User already exists with this email' });
        }
        
        // Hash password
        const hashedPassword = await bcrypt.hash(password, 10);
        
        // Insert new user
        const [result] = await connection.execute(
            'INSERT INTO users (name, email, phone, password) VALUES (?, ?, ?, ?)',
            [name, email, phone, hashedPassword]
        );
        
        connection.release();
        
        console.log('✅ User registered successfully:', email);
        res.json({ 
            success: true,
            message: 'User registered successfully',
            userId: result.insertId 
        });
        
    } catch (error) {
        console.error('❌ Registration error:', error.message);
        res.status(500).json({ error: 'Internal server error: ' + error.message });
    }
});

// User Login
app.post('/api/login', async (req, res) => {
    try {
        console.log('🔐 Login attempt:', { email: req.body.email });
        const { email, password } = req.body;
        
        if (!email || !password) {
            return res.status(400).json({ error: 'Email and password are required' });
        }
        
        const connection = await pool.getConnection();
        
        // Find user by email
        const [users] = await connection.execute(
            'SELECT * FROM users WHERE email = ?',
            [email]
        );
        
        connection.release();
        
        if (users.length === 0) {
            console.log('❌ Login failed: User not found');
            return res.status(401).json({ error: 'Invalid email or password' });
        }
        
        const user = users[0];
        
        // Verify password
        const isPasswordValid = await bcrypt.compare(password, user.password);
        
        if (!isPasswordValid) {
            console.log('❌ Login failed: Invalid password');
            return res.status(401).json({ error: 'Invalid email or password' });
        }
        
        // Create session
        req.session.userId = user.id;
        req.session.userName = user.name;
        req.session.userEmail = user.email;
        
        console.log('✅ Login successful:', user.email);
        res.json({ 
            success: true,
            message: 'Login successful',
            user: {
                id: user.id,
                name: user.name,
                email: user.email,
                phone: user.phone
            }
        });
        
    } catch (error) {
        console.error('❌ Login error:', error.message);
        res.status(500).json({ error: 'Internal server error: ' + error.message });
    }
});

// User Logout
app.post('/api/logout', (req, res) => {
    req.session.destroy((err) => {
        if (err) {
            return res.status(500).json({ error: 'Logout failed' });
        }
        res.json({ success: true, message: 'Logout successful' });
    });
});

// Check authentication status
app.get('/api/auth/status', (req, res) => {
    if (req.session.userId) {
        res.json({ 
            authenticated: true,
            user: {
                id: req.session.userId,
                name: req.session.userName,
                email: req.session.userEmail
            }
        });
    } else {
        res.json({ authenticated: false });
    }
});

// Get all listings (public) - ONLY APPROVED LISTINGS
// This endpoint only returns listings with status = 'active' (approved by admin)
// Pending, rejected, and inactive listings are NOT shown to the public
app.get('/api/listings', async (req, res) => {
    try {
        const connection = await pool.getConnection();
        const [listings] = await connection.execute(`
            SELECT l.*, u.name as user_name 
            FROM listings l 
            LEFT JOIN users u ON l.user_id = u.id 
            WHERE l.status = 'active'
            ORDER BY l.created_at DESC
        `);
        connection.release();
        
        // Format price for display
        const formattedListings = listings.map(listing => ({
            ...listing,
            price: listing.price ? `Rs ${Number(listing.price).toLocaleString()}` : 'Contact for Price'
        }));
        
        res.json({ success: true, listings: formattedListings });
    } catch (error) {
        console.error('Listings error:', error);
        res.status(500).json({ error: 'Internal server error: ' + error.message });
    }
});

// CREATE NEW LISTING - REQUIRES ADMIN APPROVAL
// All new listings are created with status = 'pending'
// They will NOT appear on the public website until admin approves them
// Admin can approve/reject listings from the admin panel
app.post('/api/listings', requireAuth, async (req, res) => {
    try {
        console.log('📦 Creating new listing:', { 
            title: req.body.title,
            category: req.body.category,
            price: req.body.price,
            location: req.body.location,
            phone_number: req.body.phone_number
        });
        
        const {
            title,
            category,
            price,
            location,
            description,
            tags,
            phone_number,
            whatsapp_link,
            image_url
        } = req.body;

        // Validate required fields
        if (!title || !category || !location || !description || !phone_number) {
            return res.status(400).json({ 
                success: false,
                error: 'Missing required fields: title, category, location, description, and phone_number are required' 
            });
        }

        let storedImagePath = '';
        try {
            storedImagePath = await saveListingImage(image_url, req.session.userId);
        } catch (imageError) {
            console.error('❌ Image processing error:', imageError.message);
            return res.status(400).json({
                success: false,
                error: 'Invalid image data. Please upload a valid image file.'
            });
        }

        const connection = await pool.getConnection();
        
        // Insert new listing - FIXED COLUMN NAMES
        const [result] = await connection.execute(
            `INSERT INTO listings (
                title, category, price, location, description, 
                tags, phone_number, whatsapp_link, image_url, user_id, status
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                title,
                category,
                price ? parseFloat(price) : null,
                location,
                description,
                tags || '',
                phone_number,
                whatsapp_link || '',
                storedImagePath,
                req.session.userId,
                'pending'  // New listings require admin approval
            ]
        );

        // Get the newly created listing
        const [newListings] = await connection.execute(`
            SELECT l.*, u.name as user_name 
            FROM listings l 
            LEFT JOIN users u ON l.user_id = u.id 
            WHERE l.id = ?
        `, [result.insertId]);

        connection.release();

        const newListing = newListings[0];
        
        // Format price for response
        const formattedListing = {
            ...newListing,
            price: newListing.price ? `Rs ${Number(newListing.price).toLocaleString()}` : 'Contact for Price'
        };

        console.log('✅ Listing created successfully (pending approval):', formattedListing.title);
        console.log('📋 Listing status:', formattedListing.status, '- Will NOT appear on website until approved');
        res.status(201).json({
            success: true,
            message: 'Your listing has been submitted successfully! It is now pending admin approval and will NOT be visible on the website until an admin approves it.',
            listing: formattedListing,
            status: 'pending',
            requiresApproval: true
        });

    } catch (error) {
        console.error('❌ Create listing error:', error.message);
        console.error('❌ Full error details:', error);
        res.status(500).json({ 
            success: false,
            error: 'Failed to create listing: ' + error.message 
        });
    }
});

// Get listings by category (public) - ONLY APPROVED LISTINGS
// Only returns approved (active) listings for the specified category
app.get('/api/listings/category/:category', async (req, res) => {
    try {
        const { category } = req.params;
        const connection = await pool.getConnection();
        
        const [listings] = await connection.execute(`
            SELECT l.*, u.name as user_name 
            FROM listings l 
            LEFT JOIN users u ON l.user_id = u.id 
            WHERE l.category = ? AND l.status = 'active'
            ORDER BY l.created_at DESC
        `, [category]);
        
        connection.release();
        
        // Format price for display
        const formattedListings = listings.map(listing => ({
            ...listing,
            price: listing.price ? `Rs ${Number(listing.price).toLocaleString()}` : 'Contact for Price'
        }));
        
        res.json({ success: true, listings: formattedListings });
    } catch (error) {
        console.error('Category listings error:', error);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// Get user's own listings
app.get('/api/my-listings', requireAuth, async (req, res) => {
    try {
        const connection = await pool.getConnection();
        const [listings] = await connection.execute(`
            SELECT * FROM listings 
            WHERE user_id = ? 
            ORDER BY created_at DESC
        `, [req.session.userId]);
        
        connection.release();
        
        res.json({ success: true, listings });
    } catch (error) {
        console.error('My listings error:', error);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// Update listing
app.put('/api/listings/:id', requireAuth, async (req, res) => {
    try {
        const { id } = req.params;
        const { title, description, price, category, location, image_url, status } = req.body;
        
        const connection = await pool.getConnection();
        
        // Verify ownership
        const [existing] = await connection.execute(
            'SELECT user_id FROM listings WHERE id = ?',
            [id]
        );
        
        if (existing.length === 0) {
            connection.release();
            return res.status(404).json({ error: 'Listing not found' });
        }
        
        if (existing[0].user_id !== req.session.userId) {
            connection.release();
            return res.status(403).json({ error: 'Not authorized to update this listing' });
        }
        
        await connection.execute(
            'UPDATE listings SET title=?, description=?, price=?, category=?, location=?, image_url=?, status=? WHERE id=?',
            [title, description, price, category, location, image_url, status, id]
        );
        
        connection.release();
        
        res.json({ success: true, message: 'Listing updated successfully' });
    } catch (error) {
        console.error('Update listing error:', error);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// Delete listing
app.delete('/api/listings/:id', requireAuth, async (req, res) => {
    try {
        const { id } = req.params;
        
        const connection = await pool.getConnection();
        
        // Verify ownership
        const [existing] = await connection.execute(
            'SELECT user_id FROM listings WHERE id = ?',
            [id]
        );
        
        if (existing.length === 0) {
            connection.release();
            return res.status(404).json({ error: 'Listing not found' });
        }
        
        if (existing[0].user_id !== req.session.userId) {
            connection.release();
            return res.status(403).json({ error: 'Not authorized to delete this listing' });
        }
        
        await connection.execute('DELETE FROM listings WHERE id = ?', [id]);
        connection.release();
        
        res.json({ success: true, message: 'Listing deleted successfully' });
    } catch (error) {
        console.error('Delete listing error:', error);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// Get total ads count for admin panel
app.get('/api/admin/stats', async (req, res) => {
    try {
        const connection = await pool.getConnection();
        
        // Get total count of all listings
        const [totalResult] = await connection.execute(
            'SELECT COUNT(*) as total FROM listings'
        );
        
        // Get count by status
        const [pendingResult] = await connection.execute(
            "SELECT COUNT(*) as count FROM listings WHERE status = 'pending'"
        );
        
        const [activeResult] = await connection.execute(
            "SELECT COUNT(*) as count FROM listings WHERE status = 'active'"
        );
        
        const [rejectedResult] = await connection.execute(
            "SELECT COUNT(*) as count FROM listings WHERE status = 'rejected'"
        );
        
        const [inactiveResult] = await connection.execute(
            "SELECT COUNT(*) as count FROM listings WHERE status = 'inactive'"
        );
        
        connection.release();
        
        res.json({
            success: true,
            stats: {
                total: totalResult[0].total || 0,
                pending: pendingResult[0].count || 0,
                active: activeResult[0].count || 0,
                rejected: rejectedResult[0].count || 0,
                inactive: inactiveResult[0].count || 0
            }
        });
    } catch (error) {
        console.error('Admin stats error:', error);
        res.status(500).json({ 
            success: false,
            error: 'Internal server error: ' + error.message 
        });
    }
});

// Get pending listings for admin approval
// Returns COMPLETE listing data including: title, description, price, category, location, 
// image_url, tags, phone_number, whatsapp_link, user info, and all other fields
// These listings are NOT visible on the public website until approved
app.get('/api/admin/listings/pending', async (req, res) => {
    try {
        const connection = await pool.getConnection();
        const [listings] = await connection.execute(`
            SELECT l.*, u.name as user_name, u.email as user_email, u.phone as user_phone
            FROM listings l 
            LEFT JOIN users u ON l.user_id = u.id 
            WHERE l.status = 'pending'
            ORDER BY l.created_at DESC
        `);
        connection.release();
        
        console.log(`📋 Admin: Found ${listings.length} pending listings awaiting approval`);
        res.json({ success: true, listings, count: listings.length });
    } catch (error) {
        console.error('Get pending listings error:', error);
        res.status(500).json({ 
            success: false,
            error: 'Internal server error: ' + error.message 
        });
    }
});

// Get all listings for admin (including all statuses)
app.get('/api/admin/listings/all', async (req, res) => {
    try {
        const connection = await pool.getConnection();
        const [listings] = await connection.execute(`
            SELECT l.*, u.name as user_name, u.email as user_email
            FROM listings l 
            LEFT JOIN users u ON l.user_id = u.id 
            ORDER BY l.created_at DESC
        `);
        connection.release();
        
        res.json({ success: true, listings });
    } catch (error) {
        console.error('Get all listings error:', error);
        res.status(500).json({ 
            success: false,
            error: 'Internal server error: ' + error.message 
        });
    }
});

// Get listings by status for admin
app.get('/api/admin/listings/status/:status', async (req, res) => {
    try {
        const { status } = req.params;
        const connection = await pool.getConnection();
        const [listings] = await connection.execute(`
            SELECT l.*, u.name as user_name, u.email as user_email
            FROM listings l 
            LEFT JOIN users u ON l.user_id = u.id 
            WHERE l.status = ?
            ORDER BY l.created_at DESC
        `, [status]);
        connection.release();
        
        res.json({ success: true, listings });
    } catch (error) {
        console.error('Get listings by status error:', error);
        res.status(500).json({ 
            success: false,
            error: 'Internal server error: ' + error.message 
        });
    }
});

// Admin approve listing
app.put('/api/admin/listings/:id/approve', async (req, res) => {
    try {
        const { id } = req.params;
        const connection = await pool.getConnection();
        
        // Update listing status to active
        await connection.execute(
            "UPDATE listings SET status = 'active' WHERE id = ?",
            [id]
        );
        
        // Get updated listing
        const [listings] = await connection.execute(
            'SELECT * FROM listings WHERE id = ?',
            [id]
        );
        
        connection.release();
        
        if (listings.length === 0) {
            return res.status(404).json({ success: false, error: 'Listing not found' });
        }
        
        res.json({
            success: true,
            message: 'Listing approved successfully',
            listing: listings[0]
        });
    } catch (error) {
        console.error('Approve listing error:', error);
        res.status(500).json({ 
            success: false,
            error: 'Internal server error: ' + error.message 
        });
    }
});

// Admin reject listing
app.put('/api/admin/listings/:id/reject', async (req, res) => {
    try {
        const { id } = req.params;
        const connection = await pool.getConnection();
        
        // Update listing status to rejected
        await connection.execute(
            "UPDATE listings SET status = 'rejected' WHERE id = ?",
            [id]
        );
        
        // Get updated listing
        const [listings] = await connection.execute(
            'SELECT * FROM listings WHERE id = ?',
            [id]
        );
        
        connection.release();
        
        if (listings.length === 0) {
            return res.status(404).json({ success: false, error: 'Listing not found' });
        }
        
        res.json({
            success: true,
            message: 'Listing rejected successfully',
            listing: listings[0]
        });
    } catch (error) {
        console.error('Reject listing error:', error);
        res.status(500).json({ 
            success: false,
            error: 'Internal server error: ' + error.message 
        });
    }
});

// Error handling middleware
app.use((error, req, res, next) => {
    console.error('🚨 Unhandled error:', error);
    res.status(500).json({ 
        success: false,
        error: 'Internal server error',
        message: error.message 
    });
});

// 404 handler
app.use((req, res) => {
    res.status(404).json({ 
        success: false,
        error: 'Endpoint not found' 
    });
});

// Start server
app.listen(PORT, async () => {
    console.log('\n🚀 ==================================');
    console.log('🚀 ApeRatnapura Server Starting...');
    console.log('🚀 ==================================\n');
    console.log(`📍 Server running on: http://localhost:${PORT}`);
    console.log(`📝 Login page: http://localhost:${PORT}/login`);
    console.log(`🏠 Main page: http://localhost:${PORT}/main`);
    console.log(`🔧 API Test: http://localhost:${PORT}/api/test`);
    console.log(`❤️  Health Check: http://localhost:${PORT}/api/health\n`);
    
    console.log('💾 Initializing database...');
    await initializeDatabase();
    
    console.log('\n✅ Server is ready!');
    console.log('👉 Try these test credentials:');
    console.log('   Email: test@example.com');
    console.log('   Password: password123\n');
    
    console.log('📋 Available API Endpoints:');
    console.log('   POST /api/register - User registration');
    console.log('   POST /api/login - User login');
    console.log('   POST /api/logout - User logout');
    console.log('   GET  /api/auth/status - Check auth status');
    console.log('   GET  /api/listings - Get all listings');
    console.log('   POST /api/listings - Create new listing');
    console.log('   GET  /api/listings/category/:category - Get listings by category');
    console.log('   GET  /api/my-listings - Get user listings');
    console.log('   PUT  /api/listings/:id - Update listing');
    console.log('   DELETE /api/listings/:id - Delete listing\n');
});