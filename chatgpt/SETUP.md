# ChatGPT Custom GPT Setup Guide

## Quick Setup

### 1. Create the Custom GPT

1. Go to https://chat.openai.com/gpts/editor
2. Click "Create a GPT"
3. Give it a name: "Sales Data Assistant" (or similar)
4. Add a description: "Query and analyze company sales data with natural language"

### 2. Configure Instructions

1. Click "Configure" tab
2. Paste the content from `instructions.md` into the "Instructions" field

### 3. Add the Action

1. Scroll down to "Actions"
2. Click "Create new action"
3. Paste the entire content from `action-schema.json`
4. Click "Save"

### 4. Configure OAuth

1. In the Actions section, scroll to "Authentication"
2. Select "OAuth"
3. Fill in:
   - **Authentication Type:** OAuth
   - **Client ID:** `clientid`
   - **Client Secret:** `clientsecret`
   - **Authorization URL:** `authurl`
   - **Token URL:** `tokenauth`
   - **Scope:** `openid email profile`
   - **Token Exchange Method:** Default (POST request)

4. **IMPORTANT:** Copy the "Callback URL" shown
5. Go to [Google Cloud Console → Credentials](https://console.cloud.google.com/apis/credentials?project=project)
6. Click on your OAuth client
7. Add the callback URL to "Authorized redirect URIs"
8. Click "Save"

### 5. Test It

1. Click "Save" in the Custom GPT
2. Go to the "Preview" tab
3. Try asking: "What's our total revenue?"
4. If prompted, click "Sign in with Google" and authenticate
5. The GPT should query the data and respond!

## Example Questions to Test

- "What's our total revenue?"
- "Show me sales by store"
- "How many sales did we have last week?"
- "What's the average sale amount?"
- "Show me sales trends over time"
- "Which store has the highest sales?"

## Troubleshooting

### "I need you to authenticate" 
- Click the authentication link
- Sign in with your Google account
- Grant permissions

### "Error: redirect_uri_mismatch"
- Make sure you added the callback URL to Google Cloud Console
- Wait 1-2 minutes for changes to propagate
- Try again

### "No results" or "Empty data"
- Check your permissions in BigQuery
- Run: `SELECT * FROM user_permissions WHERE user_email = 'your-email@example.com'`
- Make sure you have store access configured

### Action not working
- Verify the API is deployed: Visit `https://bigquery-api-###.us-central1.run.app/`
- Check Cloud Run logs for errors
- Make sure OAuth credentials are set in Cloud Run environment variables

## Updating

### To Update Instructions
1. Edit `instructions.md`
2. Copy the new content
3. Go to ChatGPT → Your GPT → Configure → Instructions
4. Paste and save

### To Update Action Schema
1. Edit `action-schema.json`
2. Go to ChatGPT → Your GPT → Configure → Actions
3. Click on the action
4. Replace the schema
5. Click "Save"

### To Update API Endpoint
1. Deploy new version to Cloud Run
2. If URL changed, update `servers.url` in `action-schema.json`
3. Update the action in ChatGPT

## Security Notes

- Users can only see data they have permissions for
- All queries are logged in Cloud Run with user email
- OAuth tokens expire - users will need to re-authenticate periodically
- Monitor Cloud Run logs for suspicious activity

## Sharing

- Set to "Only me" for personal use
- Set to "Anyone with link" to share with team (requires privacy policy URL)
- Users must authenticate individually - permissions are per-user
