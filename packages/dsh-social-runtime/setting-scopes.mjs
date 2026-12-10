// Editing ownership, not a change to permission or runtime semantics.
export const GLOBAL_SETTING_KEYS=Object.freeze(['webSearchPerTurn','webFetchPerTurn','webSearchHourly','webFetchHourly','browserShareEnabled','browserShareScreenshotAllowed','backgroundHourlyCalls','backgroundDailyCalls','proactiveEnabled','proactiveCooldown','proactiveMax','quietHours','curiosityStrength','continuityEnabled','emotionUnifiedEnabled','delayEnabled','inputQuietSeconds','incompleteWaitSeconds']);
const features = {
 agents: ['chatModelRoute','backgroundModelRoute'],
 personality: ['signatureEnabled', 'qzoneEnabled', 'relayEnabled', 'lurkingEnabled', 'lurkingMinutes', 'timedProactiveEnabled', 'eventProactiveEnabled', 'eventLifeEnabled', 'eventVideoEnabled', 'eventConcernEnabled', 'eventMaxAgeHours', 'emotionProactiveEnabled', 'proactiveRecheckEnabled', 'feedbackAdaptiveEnabled', 'emotionOpportunityFloor', 'feedbackWindowMinutes', 'feedbackSilenceThreshold', 'feedbackReduction'],
 voice: ['voiceEnabled', 'asrEnabled', 'musicRecognitionEnabled', 'voiceChance', 'ttsSpeed', 'cosySpeechSpeed', 'indexSpeechSpeed', 'cosySpeechStyle', 'indexSpeechStyle', 'voiceEmotionEnabled', 'voiceProsodyEnabled'],
 services: ['autoRecover', 'learningDiagnosticsEnabled'],
 memes: ['memeEnabled', 'memeChance', 'memeGap', 'collectMemes', 'memeReviewEnabled', 'memeReviewDailyCalls', 'memeOnlyEnabled'],
 planner: ['remindersEnabled','plannerMentionChance'],
 expansion: ['expandedLifeEnabled', 'emotionSettlementEnabled', 'feelingMemoryEnabled', 'feelingHalfLifeHours', 'lifeProjectContinuityEnabled', 'lifeProjectLifecycleEnabled', 'lifeExperienceEnabled', 'lifeContinuationRatio'],
 video: ['animeFrameLookupEnabled', 'videoEnabled', 'videoAutonomous', 'videoInterestSelection', 'videoResumeEnabled', 'videoCrossPartEnabled', 'videoExploreRatio', 'videoAsr', 'videoTrigger', 'videoDaily', 'videoAutoDaily', 'videoAutoMinutes', 'videoModelCalls', 'videoMaxMinutes', 'videoFrames', 'videoAdaptive', 'videoDetailLevel', 'videoExtraRounds', 'videoFrameBudget'],
 continuity: ['crossChatEnabled', 'topicMemoryEnabled', 'topicEvolutionEnabled', 'topicSourceRecallEnabled', 'followupEnabled', 'memoryCorrectionEnabled', 'topicRetentionDays', 'contextFocusLimit', 'followupMaxDays', 'followupCooldownHours'],
 relationships: ['habitLearningEnabled', 'observedHabitsEnabled', 'habitDefaultDays'],
 interests: ['interestOpinionsEnabled', 'forumReadingEnabled'],
 identity: ['styleContinuityEnabled', 'styleWindowHours', 'chatPerspectiveEnabled', 'cultureExpressionMode', 'learnedExpressionsEnabled', 'mediaExpressionLearningEnabled']
};
export const SETTING_OWNERS=Object.freeze(Object.fromEntries([...GLOBAL_SETTING_KEYS.map(k=>[k,'global']),...Object.entries(features).flatMap(([owner,keys])=>keys.map(k=>[k,owner]))]));
export const pickGlobalControls=c=>Object.fromEntries(GLOBAL_SETTING_KEYS.map(k=>[k,c[k]]));
