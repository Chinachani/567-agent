import {
	isCodingAgentMcpReloadStarted,
	readCodingAgentBackgroundTasksObservation,
	readCodingAgentGoalObservation,
	readCodingAgentMcpReloadFinished,
	readCodingAgentPlanModeObservation,
	readCodingAgentSubagentsObservation,
	readCodingAgentTodoObservation,
} from "@567agent/coding-agent/session-extensions";
import type { SessionEvent } from "@567agent/runtime-core";
import { createConversationUserMessage } from "@shared/conversation";
import { i18n } from "@shared/i18n";
import {
	activeSessionAtom,
	activeSessionStreamingAtom,
	activeToolNamesAtom,
	type BackgroundTask,
	backgroundTasksBySessionAtom,
	type ChatConversationItem,
	chatMessagesAtom,
	contextCompactionEligibilityAtom,
	contextUsageAtom,
	goalStateBySessionAtom,
	isCompactingAtom,
	isReloadingMcpAtom,
	lastTurnUsageAtom,
	planModeStateBySessionAtom,
	projectsAtom,
	promptPredictingAtom,
	promptSuggestionsAtom,
	retryProgressAtom,
	subagentsBySessionAtom,
	todoItemsBySessionAtom,
} from "@shared/store/atoms";
import {
	getQueuedDispatchSeq,
	getQueueForSession,
	messageQueueBySessionAtom,
	type QueuedMessage,
	setQueueForSessionAtom,
	setQueuePausedAtom,
} from "@shared/store/message-queue-atoms";
import { showToast } from "@shared/store/toast-atoms";
import { getDefaultStore, useSetAtom } from "jotai";
import { type MutableRefObject, useCallback, useEffect, useRef } from "react";
import {
	appendError,
	appendTextDelta,
	appendThinkingDelta,
	finalizeMessage,
	finishAssistantTurn,
	getActiveAssistantTurnStartedAt,
	getOpenSessionToken,
	handleToolEnd,
	handleToolPhase,
	handleToolStart,
	nextId,
	startAssistantTurn,
	toChatErrorDetails,
	turnStatsCache,
} from "../services/chat-service";
import { applyCompactionStep } from "../services/compaction-step";
import { clearCachedContextComposition, writeCachedContextComposition } from "../services/context-composition-cache";
import { ConversationProjection } from "../services/conversation-projection";
import { applyAgentEndHistoryRefresh } from "../services/live-history-patch";
import {
	reconcileOptimisticUserMessages,
	rememberOptimisticUserMessage,
} from "../services/optimistic-user-message-cache";
import { diffConsumedQueueEntries } from "../services/queue-mirror";
import type { ActiveSessionHandle } from "./session-manager-types";

const DELTA_FLUSH_INTERVAL_MS = 100;
const STREAMING_STATE_RECONCILE_INTERVAL_MS = 5_000;
const STREAMING_STATE_MISSES_REQUIRED = 2;
// Keep a 100ms ceiling rather than rAF: markdown re-parse of the live tail is the
// expensive work, and a 120Hz display would otherwise commit ~2× more parses.

export interface SessionEventController {
	bumpSuggestionToken: (runtimeId: string) => void;
	createSessionEventHandler: (runtimeId: string) => (event: SessionEvent) => void;
	resetEventBuffers: () => void;
}

interface SessionEventControllerOptions {
	activeSessionRef: MutableRefObject<ActiveSessionHandle | null>;
}

function getProjects() {
	return getDefaultStore().get(projectsAtom);
}

export function useSessionEventController({ activeSessionRef }: SessionEventControllerOptions): SessionEventController {
	const setChatMessages = useSetAtom(chatMessagesAtom);
	const setActiveSessionStreaming = useSetAtom(activeSessionStreamingAtom);
	const setRetryProgress = useSetAtom(retryProgressAtom);
	const setLastTurnUsage = useSetAtom(lastTurnUsageAtom);
	const setContextUsage = useSetAtom(contextUsageAtom);
	const setCompactionEligibility = useSetAtom(contextCompactionEligibilityAtom);
	const setIsCompacting = useSetAtom(isCompactingAtom);
	const setIsReloadingMcp = useSetAtom(isReloadingMcpAtom);
	const setBackgroundTasks = useSetAtom(backgroundTasksBySessionAtom);
	const setSubagents = useSetAtom(subagentsBySessionAtom);
	const setActiveToolNames = useSetAtom(activeToolNamesAtom);
	const setTodoItems = useSetAtom(todoItemsBySessionAtom);
	const setGoalStates = useSetAtom(goalStateBySessionAtom);
	const setPlanModeStates = useSetAtom(planModeStateBySessionAtom);
	const setPromptSuggestions = useSetAtom(promptSuggestionsAtom);
	const setPromptPredicting = useSetAtom(promptPredictingAtom);
	const suggestionTokenRef = useRef<Map<string, number>>(new Map());
	const turnStartDispatchSeqRef = useRef<Map<string, number>>(new Map());
	const pendingTextDeltaRef = useRef("");
	const pendingThinkingDeltaRef = useRef("");
	const deltaTimerRef = useRef<number | null>(null);
	const quotaRefreshTimerRef = useRef<number | null>(null);
	const pendingDeltaSessionRef = useRef<string | null>(null);
	const conversationProjectionRef = useRef(new ConversationProjection());
	const streamingStateMissesRef = useRef<Map<string, number>>(new Map());
	const streamingStateRecoveryRef = useRef<Set<string>>(new Set());
	const streamingStateChecksRef = useRef<Set<string>>(new Set());

	const markPredicting = useCallback(
		(runtimeId: string, predicting: boolean) => {
			setPromptPredicting((previous) => {
				if (predicting) return { ...previous, [runtimeId]: true };
				if (!(runtimeId in previous)) return previous;
				const next = { ...previous };
				delete next[runtimeId];
				return next;
			});
		},
		[setPromptPredicting],
	);

	const bumpSuggestionToken = useCallback((runtimeId: string) => {
		const tokens = suggestionTokenRef.current;
		tokens.set(runtimeId, (tokens.get(runtimeId) ?? 0) + 1);
	}, []);

	const resetEventBuffers = useCallback(() => {
		if (deltaTimerRef.current !== null) {
			window.clearTimeout(deltaTimerRef.current);
			deltaTimerRef.current = null;
		}
		pendingTextDeltaRef.current = "";
		pendingThinkingDeltaRef.current = "";
		pendingDeltaSessionRef.current = null;
		conversationProjectionRef.current.reset();
	}, []);

	const flushDeltas = useCallback(() => {
		if (deltaTimerRef.current !== null) {
			window.clearTimeout(deltaTimerRef.current);
			deltaTimerRef.current = null;
		}
		const textDelta = pendingTextDeltaRef.current;
		const thinkingDelta = pendingThinkingDeltaRef.current;
		const owningSession = pendingDeltaSessionRef.current;
		const hasAssistantEvents = conversationProjectionRef.current.hasPendingEvents();
		pendingTextDeltaRef.current = "";
		pendingThinkingDeltaRef.current = "";
		pendingDeltaSessionRef.current = null;

		if (
			owningSession &&
			(activeSessionRef.current?.runtimeId !== owningSession ||
				getDefaultStore().get(activeSessionAtom)?.runtimeId !== owningSession)
		)
			return;
		if (hasAssistantEvents || textDelta || thinkingDelta) {
			setChatMessages((previous) => {
				if (hasAssistantEvents) return conversationProjectionRef.current.flush(previous);
				let next = previous;
				if (thinkingDelta) next = appendThinkingDelta(next, thinkingDelta);
				if (textDelta) next = appendTextDelta(next, textDelta);
				return next;
			});
		}
	}, [activeSessionRef, setChatMessages]);

	const scheduleDeltaFlush = useCallback(() => {
		if (deltaTimerRef.current === null) {
			deltaTimerRef.current = window.setTimeout(flushDeltas, DELTA_FLUSH_INTERVAL_MS);
		}
	}, [flushDeltas]);

	// A terminal prompt receipt can settle the UI when the lifecycle event is lost.
	// Commit buffered protocol events synchronously before the sender finalizes the tail.
	useEffect(
		() =>
			getDefaultStore().sub(activeSessionStreamingAtom, () => {
				if (!getDefaultStore().get(activeSessionStreamingAtom)) flushDeltas();
			}),
		[flushDeltas],
	);

	useEffect(
		() => () => {
			resetEventBuffers();
			streamingStateMissesRef.current.clear();
			streamingStateRecoveryRef.current.clear();
			streamingStateChecksRef.current.clear();
			if (quotaRefreshTimerRef.current !== null) {
				window.clearTimeout(quotaRefreshTimerRef.current);
				quotaRefreshTimerRef.current = null;
			}
		},
		[resetEventBuffers],
	);

	// A renderer can miss the terminal lifecycle event when the runtime process,
	// IPC subscription, or window is interrupted. Keep the visible busy state
	// aligned with the runtime without using a silence timeout. A running model
	// remains authoritative for as long as getState() reports isStreaming=true.
	useEffect(() => {
		const timer = window.setInterval(() => {
			const sessionId = activeSessionRef.current?.runtimeId;
			const store = getDefaultStore();
			if (!sessionId || !store.get(activeSessionStreamingAtom)) {
				streamingStateMissesRef.current.clear();
				return;
			}
			if (streamingStateRecoveryRef.current.has(sessionId)) return;
			if (streamingStateChecksRef.current.has(sessionId)) return;
			streamingStateChecksRef.current.add(sessionId);

			void window.agent567.session
				.getState(sessionId)
				.then((state) => {
					if (
						activeSessionRef.current?.runtimeId !== sessionId ||
						!getDefaultStore().get(activeSessionStreamingAtom)
					)
						return;
					if (state.isStreaming) {
						streamingStateMissesRef.current.delete(sessionId);
						return;
					}

					const misses = (streamingStateMissesRef.current.get(sessionId) ?? 0) + 1;
					streamingStateMissesRef.current.set(sessionId, misses);
					if (misses < STREAMING_STATE_MISSES_REQUIRED) return;
					streamingStateMissesRef.current.delete(sessionId);
					streamingStateRecoveryRef.current.add(sessionId);

					const recoveryToken = getOpenSessionToken();
					const dispatchSeq = getQueuedDispatchSeq(sessionId);
					const liveMessages = getDefaultStore().get(chatMessagesAtom);
					const liveStartedAt = getActiveAssistantTurnStartedAt(liveMessages);
					void window.agent567.session
						.getFullHistory(sessionId)
						.then((history) => {
							if (
								recoveryToken !== getOpenSessionToken() ||
								activeSessionRef.current?.runtimeId !== sessionId ||
								!getDefaultStore().get(activeSessionStreamingAtom) ||
								getQueuedDispatchSeq(sessionId) !== dispatchSeq
							)
								return;
							flushDeltas();
							const mapped = reconcileOptimisticUserMessages(
								sessionId,
								conversationProjectionRef.current.projectHistory(history),
							);
							const mappedTail = mapped.at(-1);
							const hasCompletedTurn =
								mappedTail?.kind === "agent" &&
								mappedTail.endedAt !== undefined &&
								(liveStartedAt === undefined ||
									mappedTail.startedAt === liveStartedAt ||
									mappedTail.endedAt >= liveStartedAt);
							if (hasCompletedTurn) {
								setChatMessages((current) => applyAgentEndHistoryRefresh(current, mapped));
							} else {
								setChatMessages((current) => finishAssistantTurn(current, Date.now(), true));
							}
							setActiveSessionStreaming(false);
							setRetryProgress(null);
						})
						.catch((error) => {
							console.warn("[useSessionEventController] streaming state recovery failed", error);
							if (
								recoveryToken !== getOpenSessionToken() ||
								activeSessionRef.current?.runtimeId !== sessionId ||
								!getDefaultStore().get(activeSessionStreamingAtom) ||
								getQueuedDispatchSeq(sessionId) !== dispatchSeq
							)
								return;
							// The runtime has already reported two idle states. If history cannot be
							// recovered, preserve the visible draft and unblock the composer as an
							// interrupted turn instead of leaving the session stuck in a busy state.
							setChatMessages((current) => finishAssistantTurn(current, Date.now(), true));
							setActiveSessionStreaming(false);
							setRetryProgress(null);
						})
						.finally(() => streamingStateRecoveryRef.current.delete(sessionId));
				})
				.catch((error) => {
					console.warn("[useSessionEventController] runtime state reconciliation failed", error);
				})
				.finally(() => streamingStateChecksRef.current.delete(sessionId));
		}, STREAMING_STATE_RECONCILE_INTERVAL_MS);
		return () => window.clearInterval(timer);
	}, [activeSessionRef, flushDeltas, setActiveSessionStreaming, setChatMessages, setRetryProgress]);

	const createSessionEventHandler = useCallback(
		(sessionId: string) => (event: SessionEvent) => {
			const openToken = getOpenSessionToken();
			// Only message-stream events mutate the currently rendered transcript. Other
			// session events include compaction/context and reconnect/status updates that
			// must still settle even if the active session atom has not mounted yet.
			const isMessageStreamEvent =
				event.channel === "assistant" ||
				event.type === "session.lifecycle" ||
				event.type === "thinking.delta" ||
				event.type === "message.delta" ||
				event.type === "message.final" ||
				event.type === "toolcall.start" ||
				event.type === "tool.start" ||
				event.type === "tool.update" ||
				event.type === "tool.phase" ||
				event.type === "tool.end" ||
				event.type === "error" ||
				event.type === "usage.update";
			if (
				isMessageStreamEvent &&
				(activeSessionRef.current?.runtimeId !== sessionId ||
					getDefaultStore().get(activeSessionAtom)?.runtimeId !== sessionId)
			) {
				return;
			}
			// Remote turns can be initiated outside this renderer (for example from
			// the paired phone), so the local stream-owner token may be empty or belong
			// to another view. The active-session guard is the relevant isolation
			// boundary: accept this session's events only while it is the visible one.
			if (event.type === "session.context.state") {
				setContextUsage({
					percent: event.state.usage.percent,
					contextTokens: event.state.usage.tokens,
					contextWindow: event.state.usage.contextWindow,
					...(event.state.usage.composition ? { composition: event.state.usage.composition } : {}),
				});
				setIsCompacting(event.state.compaction.status === "running");
				setCompactionEligibility(event.state.compaction.eligibility);
				return;
			}
			// ── kernel 队列镜像（ADR-0060）──
			// 条目「消失且非本端主动移除」= 已被 turn 消费：此刻补用户气泡，
			// 时序与模型可见顺序严格一致；agent_end 重拉由乐观对账按文本吸收。
			if (event.type === "queue.changed") {
				const queueStore = getDefaultStore();
				const prevQueue = getQueueForSession(queueStore.get(messageQueueBySessionAtom), sessionId);
				const nextQueue: QueuedMessage[] = event.entries.map((entry) => ({
					id: entry.id,
					displayText: entry.displayText,
					behavior: entry.behavior,
					kind: entry.kind ?? "message",
				}));
				queueStore.set(setQueueForSessionAtom, { runtimeId: sessionId, items: nextQueue });
				queueStore.set(setQueuePausedAtom, { runtimeId: sessionId, paused: event.paused });
				const consumedEntries = diffConsumedQueueEntries(prevQueue, nextQueue);
				if (consumedEntries.length > 0) {
					if (
						activeSessionRef.current?.runtimeId !== sessionId ||
						queueStore.get(activeSessionAtom)?.runtimeId !== sessionId
					) {
						return;
					}
					// 同一 turn 内接力消费：把上一段流先落定、并切断 assistant 草稿——
					// 否则后续 delta 仍按 draftId 续写进用户气泡**之前**的旧回复气泡里，
					// 第二条回复会显示在它自己的用户消息上方（ADR-0060）。
					flushDeltas();
					conversationProjectionRef.current.reset();
				}
				for (const consumed of consumedEntries) {
					if (consumed.kind !== "message") continue;
					const consumedMsg = createConversationUserMessage({
						id: nextId("user"),
						deliveryPhase: "pending",
						text: consumed.displayText,
						timestamp: Date.now(),
					});
					// 镜像条目只有 displayText（无 attachments/promptRef 元数据），
					// 规范消息回流后按文本吸收即可，避免元数据不等造成气泡残留。
					rememberOptimisticUserMessage(sessionId, consumedMsg, queueStore.get(chatMessagesAtom), {
						matchTextOnly: true,
					});
					setChatMessages((prev) => [...prev, consumedMsg]);
				}
				return;
			}
			// ── Lifecycle ──
			if (event.type === "session.lifecycle") {
				if (event.phase === "agent_start") {
					// 新一轮开始：让上一轮的输入预测生成（若仍在飞）回填时作废。
					bumpSuggestionToken(sessionId);
					// 快照本轮起始时的队列派发序号，供本轮 agent_end 判定重拉是否已过期。
					turnStartDispatchSeqRef.current.set(sessionId, getQueuedDispatchSeq(sessionId));
					conversationProjectionRef.current.reset();
					// agent_start 就建立真实 assistant 草稿：慢模型首包到达前也有稳定消息身份与
					// 绝对 startedAt。无用户消息介入的唤醒仍复用末尾 assistant 气泡。
					setChatMessages((prev) => startAssistantTurn(prev, event.timestamp));
					setActiveSessionStreaming(true);
				}
				if (event.phase === "agent_end" || event.phase === "aborted") {
					// Flush any pending deltas before finalizing
					flushDeltas();
					// Always reset streaming state first to unblock the UI
					const endedAt = event.timestamp;
					const startedAt = getActiveAssistantTurnStartedAt(getDefaultStore().get(chatMessagesAtom));
					const elapsed = startedAt !== undefined ? Math.max(0, endedAt - startedAt) / 1000 : 0;
					conversationProjectionRef.current.reset();
					setActiveSessionStreaming(false);
					if (startedAt !== undefined) {
						const previousUsage = getDefaultStore().get(lastTurnUsageAtom);
						const finalTurnUsage = {
							outputSpeed: previousUsage?.outputSpeed ?? 0,
							durationSeconds: Math.max(0, endedAt - startedAt) / 1000,
						};
						setLastTurnUsage(finalTurnUsage);
						const sessionPath = activeSessionRef.current?.sessionPath;
						if (sessionPath) turnStatsCache.set(sessionPath, finalTurnUsage);
					}
					// 重试期也会走到这里（agent_end 先于 retry.start），随后的
					// retry.start 会把进度重新点亮；真正结束时则不会，避免残留。
					setRetryProgress(null);
					// Write total duration onto the last assistant message
					setChatMessages((prev) => finishAssistantTurn(prev, endedAt, event.phase === "aborted"));
					const historyBase = getDefaultStore().get(chatMessagesAtom);
					const dispatchSeq = turnStartDispatchSeqRef.current.get(sessionId) ?? 0;

					// Reload history identities so user bubbles get session entryId / branch siblings
					// (optimistic messages use synthetic ids and cannot be edited until this).
					// Matching timelines keep live assistant blocks; mismatched shapes still replace.
					void window.agent567.session
						.getFullHistory(sessionId)
						.then((history) => {
							if (openToken !== getOpenSessionToken() || activeSessionRef.current?.runtimeId !== sessionId)
								return;
							// 判活：本轮结束时/后若发生过队列派发（立即发送 / 自然出队），这次历史
							// 回流已「跨到下一轮」——会冲掉下一轮的乐观用户气泡、令 draft 串台，或与
							// 已抢先落盘的 mapped 重复。跳过，交由下一轮自己的 agent_end 安全重拉。
							if (
								getQueuedDispatchSeq(sessionId) !== dispatchSeq ||
								getDefaultStore().get(chatMessagesAtom) !== historyBase ||
								getDefaultStore().get(activeSessionAtom)?.runtimeId !== sessionId
							) {
								return;
							}
							const mapped = reconcileOptimisticUserMessages(
								sessionId,
								conversationProjectionRef.current.projectHistory(history),
							);
							if (elapsed > 0) {
								for (let i = mapped.length - 1; i >= 0; i--) {
									const message = mapped[i];
									if (message.kind === "agent") {
										mapped[i] = {
											...message,
											startedAt: message.startedAt ?? startedAt,
											endedAt: message.endedAt ?? endedAt,
											durationSeconds: message.durationSeconds ?? elapsed,
										};
										break;
									}
								}
							}
							setChatMessages((liveMessages) => applyAgentEndHistoryRefresh(liveMessages, mapped));
						})
						.catch((err) => {
							console.warn("[useSessionManager] getFullHistory after agent_end failed", err);
						});

					if (event.phase === "agent_end") {
						if (quotaRefreshTimerRef.current !== null) {
							window.clearTimeout(quotaRefreshTimerRef.current);
						}
						quotaRefreshTimerRef.current = window.setTimeout(() => {
							quotaRefreshTimerRef.current = null;
							void window.agent567.api567?.refreshQuota(true);
						}, 1000);
						const active = activeSessionRef.current;
						const cwd = active?.cwd;
						const rid = active?.runtimeId;
						const projectType = cwd ? getProjects().find((p) => p.cwd === cwd)?.type : undefined;

						// 输入预测：仅交互式会话（排除批量 / 流转），且开关开启时。每轮
						// 正常完成后基于最近几轮对话异步生成 0-3 条建议，回填时校验过期。
						const predictSnapshot = getDefaultStore().get(chatMessagesAtom);
						const answer = predictSnapshot.at(-1);
						if (
							rid &&
							projectType !== "batch" &&
							answer?.kind === "agent" &&
							answer.phase === "completed" &&
							answer.text?.trim() &&
							!answer.blocks.some((block) => block.type === "error")
						) {
							const token = suggestionTokenRef.current.get(rid) ?? 0;
							void (async () => {
								try {
									const cfg = await window.agent567.config.get();
									if (cfg.experimental?.promptPrediction !== true) return;
									const conversation = buildRecentConversation(predictSnapshot);
									if (!conversation) return;
									// 进入「生成中」：末条 assistant 操作栏显示闪光提示。
									markPredicting(rid, true);
									const suggestions = await window.agent567.session.nextPromptSuggestions(rid, conversation);
									// 过期判定：该会话期间已开新轮 / 发新 prompt 则丢弃。
									if ((suggestionTokenRef.current.get(rid) ?? 0) !== token) return;
									setPromptSuggestions((prev) => {
										if (suggestions.length === 0) {
											if (!(rid in prev)) return prev;
											const next = { ...prev };
											delete next[rid];
											return next;
										}
										return { ...prev, [rid]: suggestions };
									});
								} catch (err) {
									console.warn("[useSessionManager] prompt prediction failed", err);
								} finally {
									// 退出「生成中」（成功 / 过期 / 失败均收尾）。
									markPredicting(rid, false);
								}
							})();
						}
					}
				}
				return;
			}

			// retry.end 在整个重试回合结束后才发出；首段回复已恢复时，不能继续显示「正在重新连接」。
			if (
				event.channel === "assistant" ||
				event.type === "thinking.delta" ||
				event.type === "message.delta" ||
				event.type === "message.final" ||
				event.type === "toolcall.start" ||
				event.type === "tool.start"
			) {
				setRetryProgress(null);
			}

			// ── Raw assistant protocol stream ──
			// AssistantMessageEvent stays intact across Runtime/IPC. The projection
			// batches an ordered event array instead of merging by content type.
			if (event.channel === "assistant") {
				conversationProjectionRef.current.enqueue(event);
				pendingDeltaSessionRef.current = sessionId;
				if (event.type === "text_delta" || event.type === "thinking_delta" || event.type === "toolcall_delta") {
					scheduleDeltaFlush();
				} else {
					flushDeltas();
				}
				return;
			}

			// ── Thinking delta (streaming thinking text) ──
			if (event.type === "thinking.delta") {
				if (conversationProjectionRef.current.hasRawAssistantStream()) return;
				pendingThinkingDeltaRef.current += event.delta;
				pendingDeltaSessionRef.current = sessionId;
				scheduleDeltaFlush();
				return;
			}

			// ── Text delta (streaming assistant text) ──
			if (event.type === "message.delta") {
				if (conversationProjectionRef.current.hasRawAssistantStream()) return;
				pendingTextDeltaRef.current += event.delta;
				pendingDeltaSessionRef.current = sessionId;
				scheduleDeltaFlush();
				return;
			}

			// ── Tool call generating (model started generating a tool call) ──
			if (event.type === "toolcall.start") {
				if (conversationProjectionRef.current.hasRawAssistantStream()) return;
				// Flush pending text/thinking deltas FIRST so the tool block lands
				// after any text that streamed before it (otherwise batched deltas
				// get appended on the wrong side of the tool block).
				flushDeltas();
				setChatMessages((prev) => handleToolStart(prev, event.toolCallId, event.toolName, {}));
				return;
			}

			// ── Message final (full assistant message — text, thinking, tool calls) ──
			if (event.type === "message.final" && event.message.role === "assistant") {
				if (conversationProjectionRef.current.hasRawAssistantStream()) return;
				flushDeltas();
				const { content, usage, stopReason } = event.message;
				setChatMessages((prev) => finalizeMessage(prev, content, usage, stopReason));
				return;
			}

			// ── Tool start ──
			if (event.type === "tool.start") {
				flushDeltas();
				setChatMessages((prev) =>
					handleToolStart(
						prev,
						event.toolCallId,
						event.toolName,
						(event.args as Record<string, unknown>) ?? {},
						event.startedAt,
					),
				);
				return;
			}

			// ── Tool phase (live, never persisted into LLM context) ──
			if (event.type === "tool.phase") {
				setChatMessages((prev) => handleToolPhase(prev, event.toolCallId, event.label, event.atMs));
				return;
			}

			// ── Tool end ──
			if (event.type === "tool.end") {
				flushDeltas();
				setChatMessages((prev) =>
					handleToolEnd(prev, event.toolCallId, event.result, event.isError, {
						startedAt: event.startedAt,
						durationMs: event.durationMs,
						phases: event.phases,
					}),
				);
				return;
			}

			// ── Auto-retry（退避等待中；错误本身要等重试彻底失败才会来）──
			if (event.type === "retry.start") {
				setRetryProgress({
					attempt: event.attempt,
					maxAttempts: event.maxAttempts,
					errorMessage: event.errorMessage,
					...(event.failure ? { details: toChatErrorDetails(event.failure) } : {}),
				});
				return;
			}
			if (event.type === "retry.end") {
				setRetryProgress(null);
				return;
			}

			// ── Error (provider / runtime error) ──
			if (event.type === "error") {
				flushDeltas();
				setRetryProgress(null);
				setChatMessages((prev) =>
					appendError(
						prev,
						event.error.message,
						event.retryAttempts,
						event.turnId,
						toChatErrorDetails(event.error),
					),
				);
				return;
			}

			// ── Usage update (emitted per assistant message) ──
			if (event.type === "usage.update") {
				const startedAt = getActiveAssistantTurnStartedAt(getDefaultStore().get(chatMessagesAtom));
				const elapsed = startedAt !== undefined ? Math.max(0, event.timestamp - startedAt) / 1000 : 0;
				const outputSpeed = elapsed > 0 ? event.output / elapsed : 0;
				const turnStats = { outputSpeed, durationSeconds: elapsed };
				setLastTurnUsage(turnStats);
				// Cache turn stats for session restore
				const sp = activeSessionRef.current?.sessionPath;
				if (sp != null) turnStatsCache.set(sp, turnStats);
				if (sp && event.contextComposition) {
					writeCachedContextComposition(sp, event.contextComposition);
				}
				setContextUsage({
					percent: event.contextPercent ?? null,
					contextTokens: event.contextTokens ?? null,
					contextWindow: event.contextWindow ?? 0,
					...(event.contextComposition ? { composition: event.contextComposition } : {}),
				});
				return;
			}

			// ── Compaction start ──
			if (event.type === "compaction.start") {
				if (
					activeSessionRef.current?.runtimeId === sessionId &&
					getDefaultStore().get(activeSessionAtom)?.runtimeId === sessionId
				) {
					flushDeltas();
					setChatMessages((previous) => applyCompactionStep(previous, event));
				}
				setIsCompacting(true);
				return;
			}

			// ── Compaction end ──
			if (event.type === "compaction.end") {
				if (
					activeSessionRef.current?.runtimeId === sessionId &&
					getDefaultStore().get(activeSessionAtom)?.runtimeId === sessionId
				) {
					flushDeltas();
					setChatMessages((previous) => applyCompactionStep(previous, event));
				}
				setIsCompacting(false);
				if (event.success) {
					const sessionPath = activeSessionRef.current?.sessionPath;
					if (sessionPath) clearCachedContextComposition(sessionPath);
					if (event.contextWindow !== undefined) {
						setContextUsage({
							percent: event.contextPercent ?? null,
							contextTokens: event.contextTokens ?? null,
							contextWindow: event.contextWindow,
						});
					}
					if (
						event.reason === "manual" &&
						getQueueForSession(getDefaultStore().get(messageQueueBySessionAtom), sessionId).length === 0
					) {
						const historyBase = getDefaultStore().get(chatMessagesAtom);
						const dispatchSeq = getQueuedDispatchSeq(sessionId);
						void window.agent567.session
							.getFullHistory(sessionId)
							.then((history) => {
								if (openToken !== getOpenSessionToken() || activeSessionRef.current?.runtimeId !== sessionId)
									return;
								if (
									getDefaultStore().get(chatMessagesAtom) !== historyBase ||
									getQueuedDispatchSeq(sessionId) !== dispatchSeq ||
									getDefaultStore().get(activeSessionAtom)?.runtimeId !== sessionId
								)
									return;
								setChatMessages(
									reconcileOptimisticUserMessages(
										sessionId,
										conversationProjectionRef.current.projectHistory(history),
									),
								);
							})
							.catch((error) =>
								console.warn("[useSessionManager] history refresh after compaction failed", error),
							);
					}
				} else if (event.reason === "manual") {
					showToast({
						variant: "error",
						title: i18n.t("chat:slashPanel.compaction.errorTitle"),
						message: event.errorMessage ?? i18n.t("chat:slashPanel.compaction.errorMessage"),
					});
				}
				return;
			}

			// ── 激活工具集变化（插件在会话创建之后才注册工具）──
			// openSession 时拿到的 getState 快照可能早于插件 activate，不刷新的话
			// 输入栏 badge 的 requiresActiveTool 闸门会一直按旧集合隐藏。
			if (event.type === "active_tools_update") {
				if (event.sessionId === activeSessionRef.current?.runtimeId) {
					setActiveToolNames(new Set(event.activeToolNames));
				}
				return;
			}

			// ── Coding Agent product extension updates ──
			if (event.type === "session.extension") {
				if (isCodingAgentMcpReloadStarted(event)) {
					setIsReloadingMcp(true);
					return;
				}
				if (readCodingAgentMcpReloadFinished(event)) {
					setIsReloadingMcp(false);
					return;
				}
				const backgroundTasks = readCodingAgentBackgroundTasksObservation(event);
				if (backgroundTasks) {
					const sid = activeSessionRef.current?.runtimeId;
					if (sid) {
						setBackgroundTasks((prev) => {
							const next = new Map(prev);
							if (backgroundTasks.length > 0) next.set(sid, [...backgroundTasks] as BackgroundTask[]);
							else next.delete(sid);
							return next;
						});
					}
					return;
				}
				const subagents = readCodingAgentSubagentsObservation(event);
				if (subagents) {
					const sid = activeSessionRef.current?.runtimeId;
					if (sid) {
						setSubagents((prev) => {
							const next = new Map(prev);
							if (subagents.length > 0) {
								next.set(sid, [...subagents]);
							} else {
								next.delete(sid);
							}
							return next;
						});
					}
					return;
				}
				const planModeState = readCodingAgentPlanModeObservation(event);
				if (planModeState) {
					const sid = activeSessionRef.current?.runtimeId;
					if (sid) setPlanModeStates((prev) => ({ ...prev, [sid]: planModeState }));
					return;
				}
				const goalState = readCodingAgentGoalObservation(event);
				if (goalState !== undefined) {
					setGoalStates((previous) => {
						const next = { ...previous };
						if (goalState) next[sessionId] = goalState;
						else delete next[sessionId];
						return next;
					});
					return;
				}
				const items = readCodingAgentTodoObservation(event);
				if (!items) return;
				const sid = activeSessionRef.current?.runtimeId;
				if (sid) {
					setTodoItems((prev) => {
						const next = new Map(prev);
						if (items.length > 0) {
							next.set(sid, [...items]);
						} else {
							next.delete(sid);
						}
						return next;
					});
				}
				return;
			}
		},
		[
			activeSessionRef,
			bumpSuggestionToken,
			flushDeltas,
			markPredicting,
			scheduleDeltaFlush,
			setActiveSessionStreaming,
			setActiveToolNames,
			setBackgroundTasks,
			setChatMessages,
			setContextUsage,
			setIsCompacting,
			setIsReloadingMcp,
			setLastTurnUsage,
			setPlanModeStates,
			setPromptSuggestions,
			setRetryProgress,
			setGoalStates,
			setSubagents,
			setTodoItems,
			setCompactionEligibility,
		],
	);

	return { bumpSuggestionToken, createSessionEventHandler, resetEventBuffers };
}

function buildRecentConversation(messages: ChatConversationItem[]): string {
	const relevant = messages.filter((message) => message.kind !== "event");
	let startIndex = relevant.length;
	let userCount = 0;
	for (let index = relevant.length - 1; index >= 0; index--) {
		if (relevant[index].kind === "user") {
			userCount++;
			startIndex = index;
			if (userCount >= 3) break;
		}
	}
	const lines: string[] = [];
	for (const message of relevant.slice(startIndex)) {
		const text = (message.text ?? "").trim();
		if (!text) continue;
		lines.push(`${message.kind === "user" ? "User" : "Assistant"}: ${text.slice(0, 600)}`);
	}
	return lines.join("\n\n").slice(0, 4000);
}
