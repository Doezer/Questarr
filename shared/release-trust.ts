/**
 * Release trust
 *
 * Pure derivation of one verdict ("can I grab this release safely?") from the signals Questarr
 * already has for a search result: the scoring evaluation (title match, risky file, xREL), the
 * user's preferred release groups and the blacklist.
 *
 * - risky: a signal says the release is dangerous or unwanted (nuked, executable payload,
 *   blacklisted). Nothing else can outweigh it.
 * - trusted: accepted, a clear title match, and positive evidence that is hard to fake.
 * - unverified: everything else, including whenever a check could not run.
 *
 * The verdict is computed from rejection codes and facts, not from the score, so a user
 * overriding a built-in rule weight cannot turn a nuked release into a trusted one.
 */

import type { ReleaseEvaluation } from "./release-scoring.js";

export type TrustLevel = "trusted" | "unverified" | "risky";
export type TrustTone = "good" | "neutral" | "bad";

export interface TrustReason {
  code:
    | "xrel_verified"
    | "xrel_size_mismatch"
    | "xrel_nuked"
    | "xrel_p2p_unchecked"
    | "xrel_not_found"
    | "xrel_unavailable"
    | "preferred_group"
    | "blacklisted"
    | "risky_file"
    | "non_game_media"
    | "title_unclear"
    | "rejected";
  tone: TrustTone;
  label: string;
  detail?: string;
}

export interface ReleaseTrust {
  level: TrustLevel;
  reasons: TrustReason[];
}

export interface TrustSignals {
  /** Size of the search result in bytes, to compare with the size xREL lists. */
  size?: number | undefined;
  /** The release group is one the user prefers (the preferred-groups format matched). */
  preferredGroup?: boolean;
  /** The release matches the user's global or per-game blacklist. */
  blacklisted?: boolean;
}

/** A listed release this far from the xREL size is not the same payload under the same name. */
export const XREL_SIZE_TOLERANCE = 0.25;

function sizeAgrees(size: number | undefined, xrelSize: number | undefined): boolean | undefined {
  if (!size || !xrelSize) return undefined;
  return Math.abs(size - xrelSize) / xrelSize <= XREL_SIZE_TOLERANCE;
}

function riskReasons(
  evaluation: ReleaseEvaluation,
  signals: TrustSignals
): { risky: boolean; reasons: TrustReason[] } {
  const reasons: TrustReason[] = [];
  const codes = new Set(evaluation.rejections.map((rejection) => rejection.code));
  let risky = false;

  if (evaluation.xrel === "nuked") {
    risky = true;
    reasons.push({
      code: "xrel_nuked",
      tone: "bad",
      label: "Nuked on xREL",
      ...(evaluation.xrelNukeReason ? { detail: evaluation.xrelNukeReason } : {}),
    });
  }
  if (codes.has("risky_file")) {
    risky = true;
    reasons.push({ code: "risky_file", tone: "bad", label: "Executable or script payload" });
  }
  if (codes.has("non_game_media")) {
    risky = true;
    reasons.push({
      code: "non_game_media",
      tone: "bad",
      label: "Looks like video, music or a book",
    });
  }
  if (signals.blacklisted) {
    risky = true;
    reasons.push({ code: "blacklisted", tone: "bad", label: "Blacklisted" });
  }
  return { risky, reasons };
}

function xrelReasons(
  evaluation: ReleaseEvaluation,
  agrees: boolean | undefined
): { reasons: TrustReason[]; xrelEvidence: boolean; sizeMismatch: boolean } {
  const reasons: TrustReason[] = [];
  let xrelEvidence = false;
  let sizeMismatch = false;
  const p2p = evaluation.xrel === "verified" && evaluation.xrelSource === "p2p";
  if (p2p && agrees !== false) {
    // xREL only records nukes for scene releases, so a p2p listing is a missing check, not a
    // clean one: never worded as "verified", and never a reason for the risky level
    xrelEvidence = agrees === true;
    reasons.push({
      code: "xrel_p2p_unchecked",
      tone: "neutral",
      label: "Listed on xREL as P2P",
      detail: "p2p releases cannot be checked for nukes",
    });
  } else if (evaluation.xrel === "verified") {
    if (agrees === false) {
      sizeMismatch = true;
      reasons.push({
        code: "xrel_size_mismatch",
        tone: "bad",
        label: "Name is on xREL but the size does not match",
      });
    } else if (agrees === true) {
      xrelEvidence = true;
      reasons.push({
        code: "xrel_verified",
        tone: "good",
        label: "Verified on xREL (size matches)",
      });
    } else {
      // a name alone proves nothing: anyone can upload a fake under a scene name
      reasons.push({
        code: "xrel_verified",
        tone: "neutral",
        label: "Name is on xREL (size not comparable)",
      });
    }
  } else if (evaluation.xrel === "not_found") {
    reasons.push({ code: "xrel_not_found", tone: "neutral", label: "Not listed on xREL" });
  } else if (evaluation.xrel === "unavailable") {
    reasons.push({
      code: "xrel_unavailable",
      tone: "neutral",
      label: "xREL could not be checked",
    });
  }
  return { reasons, xrelEvidence, sizeMismatch };
}

export function deriveReleaseTrust(
  evaluation: ReleaseEvaluation,
  signals: TrustSignals = {}
): ReleaseTrust {
  const { risky, reasons } = riskReasons(evaluation, signals);
  const xrel = xrelReasons(evaluation, sizeAgrees(signals.size, evaluation.xrelSizeBytes));
  const { xrelEvidence, sizeMismatch } = xrel;
  reasons.push(...xrel.reasons);

  if (signals.preferredGroup) {
    reasons.push({ code: "preferred_group", tone: "good", label: "Preferred release group" });
  }

  const clearTitle = evaluation.titleMatch === "exact" || evaluation.titleMatch === "contains";
  if (!clearTitle) {
    reasons.push({ code: "title_unclear", tone: "neutral", label: "Title match is not clear" });
  }
  if (!evaluation.accepted && !risky) {
    reasons.push({ code: "rejected", tone: "bad", label: "Rejected by the scoring profile" });
  }

  let level: TrustLevel = "unverified";
  if (risky) {
    level = "risky";
  } else if (
    evaluation.accepted &&
    clearTitle &&
    !sizeMismatch &&
    (xrelEvidence || (signals.preferredGroup && evaluation.xrel !== "unavailable"))
  ) {
    level = "trusted";
  }
  return { level, reasons };
}
