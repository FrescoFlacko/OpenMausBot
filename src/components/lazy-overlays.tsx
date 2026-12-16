import { lazyScreen } from "./lazy-screens";

// Secondary overlays, modals, and rich message renderers split out of the eager App chunk.
export const LazyTemplateChatCard = lazyScreen("TemplateChatCard", async () => (await import("./TemplateCard")).TemplateChatCard);
export const LazyAppNotices = lazyScreen("AppNotices", async () => (await import("./AppNotices")).AppNotices);
export const LazyWelcomeGate = lazyScreen("WelcomeGate", async () => (await import("./onboarding/WelcomeGate")).WelcomeGate);
export const LazyMausBotWelcome = lazyScreen("MausBotWelcome", async () => (await import("./MausBotWelcome")).MausBotWelcome);
export const LazyGuidedTour = lazyScreen("GuidedTour", async () => (await import("./onboarding/GuidedTour")).GuidedTour);
export const LazyFirstConversationTour = lazyScreen("FirstConversationTour", async () => (await import("./onboarding/FirstConversationTour")).FirstConversationTour);
export const LazyPublishTemplateHost = lazyScreen("PublishTemplateHost", async () => (await import("./publish-template")).PublishTemplateHost);
export const LazyConversationShareDialogs = lazyScreen("ConversationShareDialogs", async () => (await import("./conversation-share/ConversationShareDialogs")).ConversationShareDialogs);
