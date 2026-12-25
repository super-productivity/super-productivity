---
title: Use a scoped Jira token
type: how-to
domain: super-productivity
---

# Use a scoped Jira token

Use this guide to connect Jira Cloud with an Atlassian scoped API token.

> [!NOTE]
> Not released yet: Scoped Jira tokens ship in the first stable release after v20.4.0.

## Before you start

- A Jira Cloud site and an Atlassian account with access to the projects you want to use.
- A scoped API token for Jira. Use `read:jira-work` to search and read issues. Add `read:jira-user` for user details such as assignees. Add `write:jira-work` for issue updates, transitions, assignments, time entries, or due dates.

For a classic token or Jira Data Center, leave the Cloud ID empty. Follow the [general integration setup](https://github.com/super-productivity/super-productivity/blob/master/docs/wiki/2.07-Manage-Task-Integrations.md) for other steps.

## Create and configure the token

1. **Create a scoped API token.** Open [Atlassian API token settings](https://id.atlassian.com/manage-profile/security/api-tokens), select **Create API token with scopes**, choose Jira, and select the scopes required by the features you use. Copy the token when Atlassian displays it; you cannot retrieve it later.

2. **Find your Cloud ID.** Open `https://<site-name>.atlassian.net/_edge/tenant_info`, replacing `<site-name>` with your Jira site's subdomain. Copy the UUID shown in the tenant information.

3. **Add the Jira provider.** Open the issue provider panel, select the **+** tab, then choose **Jira** under **Setup Issue Provider**.

4. **Enter the Jira credentials.** Set **Host** to your Jira site URL, **Email / Username** to the Atlassian account used to create the token, and **Token / Password** to the scoped token.

5. **Add the Cloud ID.** Expand **Use a scoped API token** and paste the UUID into **Cloud ID**. Leave **Use Personal Access Token instead (LEGACY)** unchecked; scoped API tokens use Basic authentication.

6. **Save and test the connection.** Keep the Jira site URL in **Host**. The app sends API requests through `https://api.atlassian.com/ex/jira/<cloud-id>/rest/api/3` and uses the site URL for Jira issue links.

## If the connection fails

Check that the Cloud ID belongs to the site in **Host**. Confirm that **Email / Username** matches the account used to create the token.

Add scopes for the Jira features you enabled. For a scoped Jira Cloud token, enter a Cloud ID. Leave it empty for a classic token or Jira Data Center.

## Related

- [Manage task integrations](https://github.com/super-productivity/super-productivity/blob/master/docs/wiki/2.07-Manage-Task-Integrations.md) — add or reconfigure an issue provider
- [Manage Atlassian API tokens](https://support.atlassian.com/atlassian-account/docs/manage-api-tokens-for-your-atlassian-account/) — create, scope, and revoke API tokens
