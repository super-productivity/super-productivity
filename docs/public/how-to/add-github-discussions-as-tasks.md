---
title: Add GitHub Discussions as tasks
type: how-to
domain: super-productivity
---

# Add GitHub Discussions as tasks

> **How-to guide**: Shows how to search GitHub Discussions and add them as linked tasks.
> Use it when a repository tracks work in Discussions.

Enable the GitHub issue provider to search Discussions and add matching posts as linked tasks.

> [!NOTE]
> Not released yet: GitHub Discussions support ships in the first stable release after v20.4.0.

## Before you start

- Add a GitHub issue provider for the repository, or keep its settings open.
- Add a GitHub token that can access Discussions in the repository.
  For a classic token, use `repo` for private repositories or `public_repo` for public repositories.
  For a fine-grained token, grant the repository `Discussions: Read` permission.
  To write changes back with a fine-grained token, grant `Discussions: Read and write`.
  See [GitHub's guide to the Discussions GraphQL API](https://docs.github.com/en/graphql/guides/using-the-graphql-api-for-discussions).

## Enable Discussions

1. **Open the provider setup.**

   If GitHub already has a tab, select its gear icon.
   Otherwise, open the Issue Panel and select the **+** tab.

2. **Add GitHub if needed.**

   Choose **GitHub** under **Setup Issue Provider**.
   Enter the repository and token, then save.

3. **Turn on Discussion search.**

   In the provider settings, enable **Include discussions in search and backlog** under **Advanced Config**.

## Search and add a Discussion

1. In the GitHub provider tab, search for keywords from the Discussion title or body.
   To show only Discussions, include `is:discussion` in the search.
2. Select the add button beside a matching result.

The task links to the Discussion, and its details show the Discussion body and comments.

## Include Discussions in backlog imports

If backlog import is enabled for the provider, the Discussion option also includes matching Discussions.
The default query imports open Discussions.
GitHub Discussions cannot be assigned, so `assignee:` qualifiers in search and backlog queries do not filter them.
The provider translates `state:open` and `state:closed` to the Discussion search qualifiers `is:open` and `is:closed`.

Use GitHub's Discussion search qualifiers in a custom backlog query to narrow the results.

## Sync changes back to GitHub

The provider can write Discussion title, body, and open or closed state changes when you configure a field mapping to push those fields.
For a fine-grained token, grant `Discussions: Read and write` permission.
For a classic token, use `repo` for a private repository or `public_repo` for a public repository.

## Verify the link

Search for a known Discussion.
Its result appears as `#<number> <title>`.
Add the result as a task and open its GitHub link; the URL ends in `/discussions/<number>`.

## Related

- [Issue integration comparison](https://super-productivity.com/docs/reference/issue-integration-comparison/) — compare GitHub with other issue providers
- [GitHub Discussions GraphQL API](https://docs.github.com/en/graphql/guides/using-the-graphql-api-for-discussions) — token permissions and Discussion search
- [GitHub personal access tokens](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens) — create or configure a token