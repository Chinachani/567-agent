import { useBatchTasks } from "@domains/batch-tasks/hooks/useBatchTasks";
import { useProjectActions } from "@domains/project/hooks/useProjects";
import { cloudEnabled } from "@shared/components/cloud-slots";
import { fetchServerInfo } from "@shared/lib/api";
import { EXECUTION_MODE_STORAGE_KEY, WORKSPACE_PATH_STORAGE_KEY, writePreference } from "@shared/lib/local-preferences";
import {
	defaultConversationCwdAtom,
	defaultImConversationCwdAtom,
	deployModeAtom,
	knowledgeBaseEnabledAtom,
	knowledgeProcessingCwdAtom,
	sessionExecutionModeAtom,
	workspacePathAtom,
} from "@shared/store/atoms";
import { useSetAtom } from "jotai";
import { useEffect } from "react";

export function useAppInit(): void {
	const setWorkspacePath = useSetAtom(workspacePathAtom);
	const setDefaultConversationCwd = useSetAtom(defaultConversationCwdAtom);
	const setDefaultImConversationCwd = useSetAtom(defaultImConversationCwdAtom);
	const setSessionExecutionMode = useSetAtom(sessionExecutionModeAtom);
	const setDeployMode = useSetAtom(deployModeAtom);
	const setKnowledgeBaseEnabled = useSetAtom(knowledgeBaseEnabledAtom);
	const setKnowledgeProcessingCwd = useSetAtom(knowledgeProcessingCwdAtom);
	const { refreshProjects } = useProjectActions();
	const { refreshProjects: refreshBatchProjects } = useBatchTasks();

	useEffect(() => {
		// Fetch deploy mode from server（lite 构建不询问服务端，保持默认部署形态）
		if (cloudEnabled) {
			void fetchServerInfo()
				.then((info) => setDeployMode(info.deploy_mode))
				.catch(console.error);
		}
		// Sync workspace path from config file
		void window.agent567.config.get().then((config) => {
			if (config.workspacePath) {
				setWorkspacePath(config.workspacePath);
				writePreference(WORKSPACE_PATH_STORAGE_KEY, config.workspacePath);
			}
			if (config.defaultConversationCwd) {
				setDefaultConversationCwd(config.defaultConversationCwd);
			}
			if (config.defaultImConversationCwd) {
				setDefaultImConversationCwd(config.defaultImConversationCwd);
			}
			if (config.defaultExecutionMode) {
				setSessionExecutionMode(config.defaultExecutionMode);
				writePreference(EXECUTION_MODE_STORAGE_KEY, config.defaultExecutionMode);
			}
			setKnowledgeBaseEnabled(config.knowledgeBase?.enabled === true);
			if (config.knowledgeProcessingCwd) {
				setKnowledgeProcessingCwd(config.knowledgeProcessingCwd);
			}
		});
		void refreshProjects().catch(console.error);
		void refreshBatchProjects().catch(console.error);
		// 远程模型 & credits 余额已由 useAuth 在 token 变化时统一拉取，这里不再重复。
		// 注意：此处之前有一段 cleanup `currentUnsubscribe?.()`，但 useAppInit
		// 挂在 RootLayout 上、与应用同生命周期，cleanup 永远不会触发——已删除。
		// session 订阅的清理统一由 useSessionManager.openSession 管理。
	}, [
		setWorkspacePath,
		setDefaultConversationCwd,
		setSessionExecutionMode,
		setDeployMode,
		refreshProjects,
		refreshBatchProjects,
		setDefaultImConversationCwd,
		setKnowledgeBaseEnabled,
		setKnowledgeProcessingCwd,
	]);
}
