import { readPreference, writePreference } from "@shared/lib/local-preferences";
import posthog from "posthog-js";
import type { TelemetryContext } from "../../shared/telemetry";
import { setRendererTelemetryContext } from "./error-monitoring";

const ANONYMOUS_ID_STORAGE_KEY = "agent567-telemetry-anonymous-id";
const DEFAULT_POSTHOG_HOST = "https://us.i.posthog.com";
let anonymousId: string | undefined;
let appSessionId: string | undefined;
let currentUserId: string | undefined;
let posthogEnabled = false;
let telemetryEnabled = false;

export function initializeProductAnalytics(): void {
	const apiKey = process.env.AGENT567_POSTHOG_KEY?.trim();
	const sentryEnabled = process.env.AGENT567_SENTRY_ENABLED === "true";
	if (!apiKey && !sentryEnabled) return;
	telemetryEnabled = true;
	appSessionId = crypto.randomUUID();
	anonymousId = readAnonymousId();
	if (apiKey) {
		try {
			posthog.init(apiKey, {
				api_host: process.env.AGENT567_POSTHOG_HOST?.trim() || DEFAULT_POSTHOG_HOST,
				autocapture: false,
				capture_pageview: false,
				capture_pageleave: false,
				capture_exceptions: false,
				disable_session_recording: process.env.AGENT567_POSTHOG_REPLAY_ENABLED !== "true",
				person_profiles: "identified_only",
				bootstrap: {
					distinctID: anonymousId,
					isIdentifiedID: false,
				},
				session_recording: {
					maskAllInputs: true,
					maskTextSelector: "*",
					blockSelector: ".ph-no-capture,[data-telemetry-private]",
					recordHeaders: false,
					recordBody: false,
					recordCrossOriginIframes: false,
					captureCanvas: { recordCanvas: false },
					...readReplaySampleRate(),
				},
			});
			posthogEnabled = true;
			posthog.onSessionId(() => syncContext());
		} catch {
			posthogEnabled = false;
		}
	}
	syncContext();
}

export function setProductAnalyticsUser(userId: number | null): void {
	if (!telemetryEnabled) return;
	const nextUserId = userId === null ? undefined : `user:${userId}`;
	if (nextUserId === currentUserId) return;
	currentUserId = nextUserId;
	if (posthogEnabled) {
		try {
			if (nextUserId) {
				posthog.identify(nextUserId);
			} else {
				posthog.reset(true);
				anonymousId = posthog.get_distinct_id();
				writePreference(ANONYMOUS_ID_STORAGE_KEY, anonymousId);
			}
		} catch {
			posthogEnabled = false;
		}
	}
	syncContext();
}

export function isProductFeatureEnabled(key: string): boolean | undefined {
	return posthogEnabled ? posthog.isFeatureEnabled(key) : undefined;
}

export function onProductFeatureFlags(callback: () => void): () => void {
	return posthogEnabled ? posthog.onFeatureFlags(callback) : () => {};
}

function syncContext(): void {
	if (!telemetryEnabled || !appSessionId || !anonymousId) return;
	const posthogDistinctId = readPostHogValue(() => posthog.get_distinct_id());
	const posthogSessionId = readPostHogValue(() => posthog.get_session_id());
	const context: TelemetryContext = {
		appSessionId,
		distinctId: posthogDistinctId ?? anonymousId,
		...(posthogSessionId ? { posthogSessionId } : {}),
		...(currentUserId ? { userId: currentUserId } : {}),
	};
	setRendererTelemetryContext(context);
	try {
		window.agent567.telemetry.setContext(context);
	} catch {
		// Telemetry IPC must not affect the renderer lifecycle.
	}
}

function readPostHogValue(read: () => string): string | undefined {
	if (!posthogEnabled) return undefined;
	try {
		return read();
	} catch {
		return undefined;
	}
}

function readAnonymousId(): string {
	const stored = readPreference(ANONYMOUS_ID_STORAGE_KEY);
	if (stored?.trim()) return stored.trim();
	const created = crypto.randomUUID();
	if (stored !== undefined) writePreference(ANONYMOUS_ID_STORAGE_KEY, created);
	return created;
}

function readReplaySampleRate(): { sampleRate: number } | Record<string, never> {
	const value = process.env.AGENT567_POSTHOG_REPLAY_SAMPLE_RATE?.trim();
	if (!value) return {};
	const parsed = Number(value);
	return Number.isFinite(parsed) ? { sampleRate: Math.min(1, Math.max(0, parsed)) } : {};
}
