//@ts-nocheck
import * as REACTION_TYPES from "constants/reactions";
import { createSelector } from "reselect";
import { makeSelectClaimForUri } from "redux/selectors/claims";

const selectState = (state: unknown) => state.reactions || {};

// The answer can leave a claim out of either map, for instance when it has no reactions yet.
const countFor = (byClaimId: unknown, claimId: string, type: string) =>
  (byClaimId[claimId] && byClaimId[claimId][type]) || 0;

export const selectReactionsById = createSelector(selectState, (state) => state.reactionsById);

export const selectFetchingReactions = createSelector(selectState, (state) => state.fetchingReactions);

export const makeSelectReactionsForUri = (uri: unknown) =>
  createSelector(makeSelectClaimForUri(uri), selectReactionsById, (claim, reactionsById) => {
    return claim ? reactionsById[claim.claim_id] : {};
  });

export const makeSelectMyReactionForUri = (uri: unknown) =>
  createSelector(makeSelectClaimForUri(uri), makeSelectReactionsForUri(uri), (claim, reactions) => {
    if (!claim || !reactions || reactions.my_reactions === null) {
      return undefined;
    }
    const claimId = claim.claim_id;

    const myReactions = (reactions.my_reactions && reactions.my_reactions[claimId]) || {};
    if (myReactions[REACTION_TYPES.LIKE]) {
      return REACTION_TYPES.LIKE;
    } else if (myReactions[REACTION_TYPES.DISLIKE]) {
      return REACTION_TYPES.DISLIKE;
    } else {
      // Ignore other types of reactions for now
      return undefined;
    }
  });

export const makeSelectLikeCountForUri = (uri: unknown) =>
  createSelector(makeSelectClaimForUri(uri), makeSelectReactionsForUri(uri), (claim, reactions) => {
    if (!claim || !reactions || reactions.my_reactions === null || reactions.others_reactions === null) {
      return 0;
    }
    const claimId = claim.claim_id;

    let count = 0;
    if (reactions.others_reactions) {
      count += countFor(reactions.others_reactions, claimId, REACTION_TYPES.LIKE);
    }
    if (reactions.my_reactions) {
      count += countFor(reactions.my_reactions, claimId, REACTION_TYPES.LIKE);
    }

    return count;
  });

export const makeSelectDislikeCountForUri = (uri: unknown) =>
  createSelector(makeSelectClaimForUri(uri), makeSelectReactionsForUri(uri), (claim, reactions) => {
    if (!claim || !reactions || reactions.my_reactions === null || reactions.others_reactions === null) {
      return 0;
    }
    const claimId = claim.claim_id;

    let count = 0;
    if (reactions.others_reactions) {
      count += countFor(reactions.others_reactions, claimId, REACTION_TYPES.DISLIKE);
    }
    if (reactions.my_reactions) {
      count += countFor(reactions.my_reactions, claimId, REACTION_TYPES.DISLIKE);
    }

    return count;
  });
