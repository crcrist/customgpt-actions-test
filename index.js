/**
 * BigQuery API with OAuth Authentication and Database-Driven Row-Level Security
 * 
 * ARCHITECTURE OVERVIEW:
 * 1. User authenticates via Google OAuth through ChatGPT
 * 2. API receives OAuth token and extracts user email
 * 3. API queries BigQuery user_permissions table to get what stores/markets user can access
 * 4. API automatically injects WHERE clauses into user's SQL queries to enforce permissions
 * 5. User only sees data they're authorized to see
 * 
 * SECURITY FLOW:
 * ChatGPT → OAuth (Google) → API verifies token → Get user email → 
 * Query permissions DB → Filter data → Return only authorized data
 */

const express = require('express');
const cors = require('cors');
const { BigQuery } = require('@google-cloud/bigquery');
const { OAuth2Client } = require('google-auth-library');

const app = express();

// Initialize BigQuery client (uses service account credentials from Cloud Run by default)
const bigquery = new BigQuery();

// OAuth configuration - these come from environment variables set in Cloud Run
// NEVER commit these values to GitHub - always use environment variables
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID;
const GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET;
const REDIRECT_URI = process.env.REDIRECT_URI;

// Initialize Google OAuth client for verifying tokens
const oauth2Client = new OAuth2Client(
  GOOGLE_CLIENT_ID,
  GOOGLE_CLIENT_SECRET,
  REDIRECT_URI
);

// ==============================================================================
// MIDDLEWARE SETUP
// ==============================================================================

// Enable CORS for all routes (allows ChatGPT to call this API)
app.use(cors());

// Parse JSON request bodies
app.use(express.json());

// Parse URL-encoded bodies (for OAuth callbacks)
app.use(express.urlencoded({ extended: true }));

// ==============================================================================
// ROW-LEVEL SECURITY FUNCTIONS
// ==============================================================================

/**
 * Fetch user permissions from BigQuery database
 * 
 * This queries the user_permissions table to find which stores and markets
 * the authenticated user is allowed to access.
 * 
 * @param {string} userEmail - The authenticated user's email address
 * @returns {Object} - Object containing arrays of allowed stores and markets
 * 
 * REQUIRED DATABASE SETUP:
 * CREATE TABLE `your-project.dataset.user_permissions` (
 *   user_email STRING,
 *   store_id INT64,
 *   market_id INT64
 * );
 * 
 * INSERT INTO `your-project.dataset.user_permissions` VALUES
 *   ('user@example.com', 101, 3),
 *   ('user@example.com', 102, 3);
 */
async function getUserPermissionsFromDB(userEmail) {
  // Parameterized query to prevent SQL injection
  const query = `
    SELECT store_id, market_id
    FROM \`optical-name-470223-i3.customgpt_table.user_permissions\`
    WHERE user_email = @userEmail
  `;

  try {
    // Execute query with parameter binding
    const [rows] = await bigquery.query({
      query: query,
      params: { userEmail: userEmail },  // @userEmail gets replaced with this value
      location: 'US'
    });

    // If user has no permissions, return empty arrays
    if (rows.length === 0) {
      console.log(`No permissions found for user: ${userEmail}`);
      return { stores: [], markets: [] };
    }

    // Extract unique store IDs and market IDs from results
    // Use Set to remove duplicates, then convert back to array
    const stores = [...new Set(rows.map(r => r.store_id))];
    const markets = [...new Set(rows.map(r => r.market_id))];

    console.log(`User ${userEmail} has access to stores: ${stores} markets: ${markets}`);
    return { stores, markets };

  } catch (error) {
    console.error('Error fetching user permissions:', error);
    // On error, deny access by returning no permissions
    return { stores: [], markets: [] };
  }
}

/**
 * Apply Row-Level Security filters to a SQL query
 * 
 * This function takes a user's SQL query and injects a WHERE clause
 * to ensure they only see data from stores they have permission to access.
 * 
 * SECURITY NOTE: This modifies the query BEFORE sending to BigQuery,
 * so even if a user tries to query all data, they'll only get their authorized subset.
 * 
 * @param {string} query - The original SQL query from the user
 * @param {Array} stores - Array of store IDs the user can access
 * @param {Array} markets - Array of market IDs the user can access (not currently used)
 * @returns {string} - Modified query with security filters injected
 * 
 * EXAMPLES:
 * Input:  "SELECT * FROM sales_table"
 * Output: "SELECT * FROM sales_table WHERE store_id IN (101,102,103)"
 * 
 * Input:  "SELECT * FROM sales_table WHERE sale_date > '2025-01-01'"
 * Output: "SELECT * FROM sales_table WHERE store_id IN (101,102,103) AND sale_date > '2025-01-01'"
 */
function applyDatabaseRLS(query, stores, markets) {
  // If user has no store permissions, return query that returns no rows
  // This is a security failsafe - no permissions = no data
  if (stores.length === 0) {
    console.log('User has no permissions - blocking all data access');
    return query.includes('WHERE') 
      ? query.replace(/WHERE/i, 'WHERE 1=0 AND')  // Add impossible condition
      : query + ' WHERE 1=0';
  }

  // Build the security filter: "store_id IN (101,102,103)"
  const storeList = stores.join(',');
  const securityFilter = `store_id IN (${storeList})`;

  // Inject the security filter into the query at the appropriate location
  // We check for different SQL clauses and insert before them
  
  if (query.toLowerCase().includes('where')) {
    // Query already has WHERE clause - add our filter with AND
    // "WHERE existing_condition" becomes "WHERE store_id IN (...) AND existing_condition"
    return query.replace(/WHERE/i, `WHERE ${securityFilter} AND`);
    
  } else if (query.toLowerCase().includes('group by')) {
    // No WHERE but has GROUP BY - insert before GROUP BY
    return query.replace(/GROUP BY/i, `WHERE ${securityFilter} GROUP BY`);
    
  } else if (query.toLowerCase().includes('order by')) {
    // No WHERE but has ORDER BY - insert before ORDER BY
    return query.replace(/ORDER BY/i, `WHERE ${securityFilter} ORDER BY`);
    
  } else if (query.toLowerCase().includes('limit')) {
    // No WHERE but has LIMIT - insert before LIMIT
    return query.replace(/LIMIT/i, `WHERE ${securityFilter} LIMIT`);
    
  } else {
    // No WHERE, GROUP BY, ORDER BY, or LIMIT - just append at the end
    return query + ` WHERE ${securityFilter}`;
  }
}

// ==============================================================================
// AUTHENTICATION MIDDLEWARE
// ==============================================================================

/**
 * Middleware to verify OAuth token and extract user identity
 * 
 * This runs on every protected endpoint. It:
 * 1. Extracts the Bearer token from the Authorization header
 * 2. Verifies the token with Google OAuth servers
 * 3. Extracts user information (email, name, etc.) from the verified token
 * 4. Attaches user info to the request object for use in route handlers
 * 
 * If token is invalid or missing, returns 401 Unauthorized
 * 
 * @middleware
 */
async function verifyToken(req, res, next) {
  try {
    // Extract Authorization header
    // Expected format: "Bearer eyJhbGciOiJSUzI1NiIsImtpZCI6..."
    const authHeader = req.headers.authorization;
    
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ 
        error: 'Missing Authorization header',
        message: 'Please provide a Bearer token'
      });
    }

    // Remove "Bearer " prefix to get just the token
    const token = authHeader.replace('Bearer ', '');

    // Verify the token with Google OAuth
    // This checks:
    // - Token is cryptographically valid
    // - Token hasn't expired
    // - Token was issued for this client ID
    const ticket = await oauth2Client.verifyIdToken({
      idToken: token,
      audience: GOOGLE_CLIENT_ID,  // Ensures token is for our app
    });

    // Extract user information from verified token
    const payload = ticket.getPayload();
    
    // Attach user info to request object so route handlers can access it
    req.user = {
      email: payload.email,      // User's email address
      name: payload.name,        // User's full name
      userId: payload.sub        // Google's unique user ID
    };

    console.log('✓ Authenticated user:', req.user.email);
    
    // Continue to the next middleware/route handler
    next();
    
  } catch (error) {
    console.error('✗ Token verification failed:', error.message);
    return res.status(401).json({ 
      error: 'Invalid token',
      message: 'Authentication failed'
    });
  }
}

// ==============================================================================
// OAUTH ENDPOINTS (Proxy to Google)
// ==============================================================================

/**
 * OAuth Authorization Endpoint
 * 
 * ChatGPT redirects users here to start OAuth flow.
 * This endpoint proxies the request to Google's OAuth servers.
 * 
 * FLOW:
 * 1. ChatGPT sends user to /oauth/authorize
 * 2. We redirect to Google login page
 * 3. User logs in with Google
 * 4. Google redirects back to ChatGPT with authorization code
 * 5. ChatGPT calls /oauth/token to exchange code for token
 * 
 * WHY PROXY? ChatGPT requires all OAuth URLs to be on the same domain as the API.
 * Since Google OAuth is on a different domain, we proxy through our API.
 */
app.get('/oauth/authorize', (req, res) => {
  // Extract OAuth parameters from ChatGPT's request
  const { redirect_uri, state, scope } = req.query;
  
  // Generate Google OAuth authorization URL
  const authUrl = oauth2Client.generateAuthUrl({
    access_type: 'offline',  // Request refresh token
    scope: scope ? scope.split(' ') : ['openid', 'email', 'profile'],  // Requested permissions
    state: state,            // Security token to prevent CSRF
    redirect_uri: redirect_uri  // Where Google should redirect after login
  });
  
  // Redirect user to Google login
  console.log('→ Redirecting to Google OAuth:', authUrl);
  res.redirect(authUrl);
});

/**
 * OAuth Token Exchange Endpoint
 * 
 * ChatGPT calls this after receiving authorization code from Google.
 * This endpoint exchanges the code for an access token (ID token).
 * 
 * FLOW:
 * 1. ChatGPT sends authorization code
 * 2. We exchange code with Google for tokens
 * 3. We return the ID token to ChatGPT
 * 4. ChatGPT uses this token in Authorization header for all API requests
 */
app.post('/oauth/token', async (req, res) => {
  try {
    const { code, grant_type, redirect_uri } = req.body;
    
    // Only support authorization_code grant type
    if (grant_type === 'authorization_code') {
      // Exchange authorization code for tokens
      const { tokens } = await oauth2Client.getToken({
        code: code,
        redirect_uri: redirect_uri
      });
      
      // Return token in OAuth2 standard format
      res.json({
        access_token: tokens.id_token,  // We use ID token as access token
        token_type: 'Bearer',
        expires_in: tokens.expiry_date 
          ? Math.floor((tokens.expiry_date - Date.now()) / 1000) 
          : 3600,
        id_token: tokens.id_token
      });
      
      console.log('✓ Token exchange successful');
      
    } else {
      res.status(400).json({ error: 'unsupported_grant_type' });
    }
  } catch (error) {
    console.error('✗ Token exchange failed:', error);
    res.status(400).json({ 
      error: 'invalid_grant',
      error_description: error.message 
    });
  }
});

// ==============================================================================
// PUBLIC ENDPOINTS (No authentication required)
// ==============================================================================

/**
 * Root endpoint - API status and documentation
 */
app.get('/', (req, res) => {
  res.json({
    message: 'BigQuery API with OAuth and Row-Level Security',
    status: 'healthy',
    version: '1.0.0',
    timestamp: new Date().toISOString(),
    endpoints: {
      '/': 'API status (public)',
      '/health': 'Health check (public)',
      '/oauth/authorize': 'OAuth authorization (public)',
      '/oauth/token': 'OAuth token exchange (public)',
      '/query': 'POST - Run BigQuery query with RLS (requires OAuth)',
      '/permissions': 'GET - View your permissions (requires OAuth)'
    },
    documentation: {
      authentication: 'OAuth 2.0 via Google',
      security: 'Database-driven row-level security',
      permissions: 'Managed via user_permissions table in BigQuery'
    }
  });
});

/**
 * Health check endpoint
 * Used by Cloud Run to verify service is running
 */
app.get('/health', (req, res) => {
  res.json({ 
    status: 'ok',
    timestamp: new Date().toISOString()
  });
});

// ==============================================================================
// PROTECTED ENDPOINTS (Authentication required)
// ==============================================================================

/**
 * View User Permissions Endpoint
 * 
 * Returns what stores and markets the authenticated user can access.
 * Useful for debugging and for users to understand their access level.
 * 
 * REQUIRES: Valid OAuth token in Authorization header
 */
app.get('/permissions', verifyToken, async (req, res) => {
  try {
    // Fetch permissions from database for this user
    const permissions = await getUserPermissionsFromDB(req.user.email);
    
    res.json({
      user: req.user.email,
      name: req.user.name,
      permissions: {
        stores: permissions.stores,
        markets: permissions.markets,
        hasAccess: permissions.stores.length > 0
      },
      message: permissions.stores.length > 0 
        ? 'You have access to data from these stores'
        : 'You do not have access to any stores',
      source: 'user_permissions table in BigQuery'
    });
    
  } catch (error) {
    console.error('Error fetching permissions:', error);
    res.status(500).json({ 
      error: 'Failed to fetch permissions',
      message: error.message 
    });
  }
});

/**
 * BigQuery Query Endpoint with Row-Level Security
 * 
 * This is the main endpoint that ChatGPT calls to query data.
 * 
 * SECURITY FLOW:
 * 1. Verify OAuth token (done by verifyToken middleware)
 * 2. Extract user email from token
 * 3. Query user_permissions table to get allowed stores
 * 4. Inject WHERE clause into user's query to filter by allowed stores
 * 5. Execute secured query in BigQuery
 * 6. Return only data user is authorized to see
 * 
 * REQUIRES: Valid OAuth token in Authorization header
 * 
 * REQUEST BODY:
 * {
 *   "query": "SELECT * FROM `project.dataset.sales_table` LIMIT 10"
 * }
 * 
 * RESPONSE:
 * {
 *   "success": true,
 *   "rowCount": 10,
 *   "rows": [...],
 *   "user": "user@example.com",
 *   "permissions": { stores: [101, 102], markets: [3, 5] },
 *   "rlsApplied": "database-driven",
 *   "securityFiltered": true
 * }
 */
app.post('/query', verifyToken, async (req, res) => {
  try {
    const { query } = req.body;

    // Validate query is provided
    if (!query) {
      return res.status(400).json({ 
        error: 'Missing required field: query',
        example: {
          query: 'SELECT * FROM `optical-name-470223-i3.customgpt_table.sales_table` LIMIT 5'
        }
      });
    }

    const userEmail = req.user.email;

    // Step 1: Fetch user's permissions from database
    console.log(`→ Fetching permissions for ${userEmail}...`);
    const permissions = await getUserPermissionsFromDB(userEmail);
    
    // Step 2: Apply row-level security filters to the query
    console.log(`→ Applying RLS filters...`);
    const securedQuery = applyDatabaseRLS(query, permissions.stores, permissions.markets);

    // Log the transformation for auditing
    console.log('Original query:', query);
    console.log('Secured query:', securedQuery);
    console.log('User permissions:', permissions);

    // Step 3: Execute the secured query in BigQuery
    console.log(`→ Executing query in BigQuery...`);
    const [rows] = await bigquery.query({
      query: securedQuery,
      location: 'US',
      labels: {
        // Add labels for query auditing in BigQuery
        user: userEmail.replace(/[^a-z0-9-_]/gi, '_'),  // Sanitize email for label
        source: 'chatgpt_api'
      }
    });

    // Step 4: Return results with metadata
    console.log(`✓ Query successful - returned ${rows.length} rows`);
    
    res.json({
      success: true,
      rowCount: rows.length,
      rows: rows,
      user: userEmail,
      permissions: permissions,
      rlsApplied: 'database-driven',
      securityFiltered: query !== securedQuery,  // Was query modified?
      timestamp: new Date().toISOString()
    });

  } catch (error) {
    console.error('✗ Query error:', error);
    
    res.status(500).json({
      success: false,
      error: error.message,
      details: error.errors || [],
      user: req.user?.email,
      timestamp: new Date().toISOString()
    });
  }
});

// ==============================================================================
// SERVER STARTUP
// ==============================================================================

const PORT = process.env.PORT || 8080;

app.listen(PORT, () => {
  console.log('='.repeat(60));
  console.log('BigQuery API with OAuth & Row-Level Security');
  console.log('='.repeat(60));
  console.log(`✓ Server running on port ${PORT}`);
  console.log(`✓ OAuth configured: ${GOOGLE_CLIENT_ID ? 'Yes' : 'No'}`);
  console.log(`✓ Row-Level Security: Database-driven`);
  console.log(`✓ Environment: ${process.env.NODE_ENV || 'development'}`);
  console.log('='.repeat(60));
});
