# BigQuery API with OAuth and Row-Level Security

A secure REST API that allows ChatGPT Custom Actions to query BigQuery with user authentication and automatic row-level security filtering.

## 🎯 What This Does

- **OAuth Authentication**: Users authenticate via Google OAuth
- **Row-Level Security**: Automatically filters data based on user permissions stored in BigQuery
- **ChatGPT Integration**: Designed to work as a Custom GPT action
- **Cloud Run Deployment**: Serverless, auto-scaling architecture

## 🏗️ Architecture

```
User → ChatGPT → OAuth (Google) → API → BigQuery
                                    ↓
                            user_permissions table
                                    ↓
                            Filtered data only
```

## 📋 Prerequisites

- Google Cloud Project with BigQuery enabled
- Google Cloud CLI (`gcloud`) installed
- Node.js 18+ (for local development)
- BigQuery dataset and tables set up

## 🚀 Quick Start

### 1. Clone and Setup

```bash
git clone <your-repo>
cd bigquery-api
npm install
```

### 2. Create BigQuery Permissions Table

```sql
-- Create the permissions table
CREATE TABLE `your-project.your-dataset.user_permissions` (
  user_email STRING,
  store_id INT64,
  market_id INT64,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP()
);

-- Add permissions for users
INSERT INTO `your-project.your-dataset.user_permissions` 
  (user_email, store_id, market_id)
VALUES
  ('user@example.com', 101, 3),
  ('user@example.com', 102, 3),
  ('user@example.com', 103, 5);
```

### 3. Set Up OAuth Credentials

1. Go to [Google Cloud Console → APIs & Services → Credentials](https://console.cloud.google.com/apis/credentials)
2. Create OAuth 2.0 Client ID (Web application)
3. Add authorized redirect URI:
   ```
   https://chat.openai.com/aip/g-YOUR-GPT-ID/oauth/callback
   ```
4. Save the Client ID and Client Secret

### 4. Deploy to Google Cloud Run

```bash
# Set your project
gcloud config set project YOUR-PROJECT-ID

# Deploy with environment variables
gcloud run deploy bigquery-api \
  --source . \
  --region us-central1 \
  --allow-unauthenticated \
  --platform managed \
  --set-env-vars GOOGLE_CLIENT_ID=YOUR_CLIENT_ID,GOOGLE_CLIENT_SECRET=YOUR_CLIENT_SECRET
```

### 5. Configure ChatGPT Custom GPT

1. Create a new Custom GPT in ChatGPT
2. Add an Action with this OpenAPI schema (update the server URL with your Cloud Run URL):

```json
{
  "openapi": "3.1.0",
  "info": {
    "title": "BigQuery API",
    "version": "1.0.0"
  },
  "servers": [
    {
      "url": "https://YOUR-SERVICE-URL.run.app"
    }
  ],
  "paths": {
    "/query": {
      "post": {
        "summary": "Query BigQuery with RLS",
        "operationId": "query_bigquery",
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "properties": {
                  "query": {
                    "type": "string",
                    "description": "SQL query to execute"
                  }
                },
                "required": ["query"]
              }
            }
          }
        },
        "responses": {
          "200": {
            "description": "Query results"
          }
        },
        "security": [{"oauth2": []}]
      }
    }
  },
  "components": {
    "securitySchemes": {
      "oauth2": {
        "type": "oauth2",
        "flows": {
          "authorizationCode": {
            "authorizationUrl": "https://YOUR-SERVICE-URL.run.app/oauth/authorize",
            "tokenUrl": "https://YOUR-SERVICE-URL.run.app/oauth/token",
            "scopes": {
              "openid": "OpenID",
              "email": "Email",
              "profile": "Profile"
            }
          }
        }
      }
    }
  }
}
```

3. Configure OAuth with your Client ID and Client Secret
4. Save and test!

## 🔒 Security Features

### Row-Level Security

The API automatically filters all queries based on user permissions:

```sql
-- User asks: "SELECT * FROM sales_table"
-- API executes: "SELECT * FROM sales_table WHERE store_id IN (101,102,103)"
```

This ensures users can only see data they're authorized to access, even if they try to query all data.

### OAuth Token Verification

Every request verifies the OAuth token with Google to ensure:
- Token is cryptographically valid
- Token hasn't expired
- User identity is authentic

## 📁 Project Structure

```
.
├── index.js          # Main API code with detailed comments
├── package.json      # Node.js dependencies
├── Dockerfile        # Container configuration
├── .dockerignore     # Files to exclude from container
└── README.md         # This file
```

## 🔧 Environment Variables

Set these in Cloud Run (NEVER commit to git):

- `GOOGLE_CLIENT_ID`: OAuth client ID from Google Cloud Console
- `GOOGLE_CLIENT_SECRET`: OAuth client secret from Google Cloud Console
- `REDIRECT_URI`: (Optional) Override default redirect URI

## 🧪 Testing

### Test OAuth Flow

1. Ask your Custom GPT a question
2. Click "Sign in with Google" when prompted
3. Authenticate with your Google account
4. Query should execute with your permissions applied

### Test Permissions

```bash
# Check your permissions
curl -H "Authorization: Bearer YOUR_TOKEN" \
  https://YOUR-SERVICE-URL.run.app/permissions
```

### Test Query

```bash
# Run a query
curl -X POST https://YOUR-SERVICE-URL.run.app/query \
  -H "Authorization: Bearer YOUR_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"query": "SELECT * FROM `project.dataset.table` LIMIT 5"}'
```

## 📊 Monitoring

View logs in Google Cloud Console:

```bash
# Stream logs
gcloud run services logs read bigquery-api --region us-central1

# View in console
https://console.cloud.google.com/run/detail/REGION/SERVICE/logs
```

## 🔄 Updating

To deploy changes:

```bash
git pull
gcloud run deploy bigquery-api \
  --source . \
  --region us-central1
```

## 🐛 Troubleshooting

### "redirect_uri_mismatch" Error

Add your ChatGPT callback URL to authorized redirect URIs in Google Cloud Console.

### "Invalid token" Error

User needs to re-authenticate. Clear the Custom GPT authentication and sign in again.

### "No permissions" / Empty Results

Check the `user_permissions` table - user's email must be listed with store access.

### Query Fails

Check BigQuery permissions - Cloud Run service account needs:
- `roles/bigquery.dataViewer`
- `roles/bigquery.jobUser`

## 🔐 Security Best Practices

- ✅ Never commit credentials to Git
- ✅ Use environment variables for secrets
- ✅ Regularly rotate OAuth client secrets
- ✅ Monitor API logs for suspicious activity
- ✅ Keep dependencies updated (`npm audit`)
- ✅ Use least-privilege IAM roles

## 📝 Customization

### Change Permission Logic

Edit the `applyDatabaseRLS()` function in `index.js` to modify how permissions are enforced.

### Add More Filters

Modify `getUserPermissionsFromDB()` to fetch additional permission types (departments, regions, etc.).

### Different Database

Replace BigQuery client with any database client - the OAuth and RLS patterns remain the same.

## 🤝 Contributing

1. Fork the repository
2. Create a feature branch
3. Make your changes with detailed comments
4. Test thoroughly
5. Submit a pull request

## 📄 License

MIT License - feel free to use this for your projects!

## 🆘 Support

For issues or questions:
1. Check the troubleshooting section
2. Review Cloud Run logs
3. Open an issue on GitHub

---

Built with ❤️ for secure BigQuery access via ChatGPT
