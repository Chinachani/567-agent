import { readPreference, writePreference } from "@shared/lib/local-preferences";
import type { Achievement, AchievementId } from "./achievements";

const STORAGE_KEY = "agent567-achievement-highest-seen";

function findAchievementIndex(achievements: readonly Achievement[], id: string | null): number {
	if (!id) return -1;
	return achievements.findIndex((achievement) => achievement.id === id);
}

export function detectAchievementPromotion(
	setId: string,
	achievements: readonly Achievement[],
	currentIndex: number,
): AchievementId | null {
	const setStorageKey = `${STORAGE_KEY}:${setId}`;
	const storedId = readPreference(setStorageKey);
	if (storedId === undefined) return null;
	const storedIndex = findAchievementIndex(achievements, storedId);
	const currentAchievement = achievements[currentIndex];
	if (!currentAchievement) return null;

	writePreference(setStorageKey, currentAchievement.id);
	if (storedId === null || currentIndex <= storedIndex) return null;
	return currentAchievement.id;
}
