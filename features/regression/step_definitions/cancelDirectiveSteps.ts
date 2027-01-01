/**
 * Steps of the "Cancel Directive" section of the vocabulary registry: the Given that seeds what a
 * `## Cancel` comment resets, an ADW workflow comment. No step reads a source file.
 */

import { Given } from '@cucumber/cucumber';
import assert from 'assert';

import { formatWorkflowComment } from '../../../adws/forge/workflowCommentsIssue.ts';
import { getMockServerState } from '../../../test/mocks/github-api-server.ts';
import { assertMadeUpAdwId } from '../support/subprocessHarness.ts';
import type { RegressionWorld } from './world.ts';

const WORKFLOW_COMMENT_LOGIN = 'adw-bot';

function commentsOn(issueNumber: number): unknown[] {
  return getMockServerState().comments[String(issueNumber)] ?? [];
}

function commentIdOf(comment: unknown): number {
  return Number((comment as { id?: unknown }).id);
}

/** Unique across issues, since the mock deletes a comment by its id alone. */
function nextCommentId(): number {
  const ids = Object.values(getMockServerState().comments).flatMap((comments) => comments.map(commentIdOf));
  return Math.max(0, ...ids.filter(Number.isFinite)) + 1;
}

/** Through the mock's state, not a recorded POST: GitHub already holds a comment when it delivers the event, and T14 counts the POSTs. */
async function appendIssueComment(world: RegressionWorld, issueNumber: number, body: string, login: string): Promise<void> {
  assert.ok(world.mockContext, 'mockContext must be initialised in a Before hook');
  const now = new Date().toISOString();
  const comment = { id: nextCommentId(), body, user: { login }, created_at: now, updated_at: now };
  const { comments } = getMockServerState();
  await world.mockContext.setState({ comments: { ...comments, [String(issueNumber)]: [...commentsOn(issueNumber), comment] } });
}

Given('issue {int} holds an ADW workflow comment for adwId {string}', async function (this: RegressionWorld, issueNumber: number, adwId: string) {
  assertMadeUpAdwId(adwId);
  await appendIssueComment(this, issueNumber, formatWorkflowComment('starting', { issueNumber, adwId }), WORKFLOW_COMMENT_LOGIN);
});
