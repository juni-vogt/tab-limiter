importScripts('i18n.js');

const tabQuery = async (options, params = {}) => {
	if (!options.countPinnedTabs) {
		params.pinned = false; // only non-pinned tabs
	}
	return await chrome.tabs.query(params);
};

const windowRemaining = async (options) => {
	const tabs = await tabQuery(options, { currentWindow: true });
	return options.maxWindow - tabs.length;
};

const totalRemaining = async (options) => {
	const tabs = await tabQuery(options);
	return options.maxTotal - tabs.length;
};

const updateBadge = async (options) => {
	// Check if the current active tab is a temporary tab
	const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
	if (activeTab) {
		const session = await getSessionData();
		const expireTimestamp = session.tempTabs[activeTab.id];
		
		if (expireTimestamp) {
			const remainingMs = expireTimestamp - Date.now();
			if (remainingMs > 0) {
				const remainingSec = Math.ceil(remainingMs / 1000);
				if (remainingSec < 60) {
					await chrome.action.setBadgeText({ text: `${remainingSec}s` });
					await chrome.action.setBadgeBackgroundColor({ color: "#FF0000" }); // Bright Red for final minute
				} else {
					const remainingMin = Math.ceil(remainingMs / 60000);
					await chrome.action.setBadgeText({ text: `${remainingMin}m` });
					await chrome.action.setBadgeBackgroundColor({ color: "#FF4500" }); // Deep Orange for minutes
				}
				return;
			}
		}
	}

	// Otherwise, display standard remaining tabs badge or clear it
	if (!options.displayBadge) {
		await chrome.action.setBadgeText({ text: "" });
		return;
	}

	const [remWindow, remTotal] = await Promise.all([
		windowRemaining(options),
		totalRemaining(options)
	]);
	
	const minRemaining = Math.max(0, Math.min(remWindow, remTotal));
	await chrome.action.setBadgeText({
		text: minRemaining.toString()
	});
	await chrome.action.setBadgeBackgroundColor({ color: "#4CAF50" }); // Green color
};
const matchDomain = (urlStr, ruleDomain) => {
	try {
		if (!urlStr) return false;
		const hostname = new URL(urlStr).hostname.toLowerCase();
		const target = ruleDomain.toLowerCase().trim();
		return hostname === target || hostname.endsWith('.' + target);
	} catch (e) {
		return false;
	}
};

const checkSiteLimitViolation = async (url, siteLimits, triggerTabId = null) => {
	const matchingRule = siteLimits.find(rule => matchDomain(url, rule.domain));
	if (!matchingRule) return null;

	const allTabs = await chrome.tabs.query({});
	let matchCount = 0;
	for (const t of allTabs) {
		const tabUrl = (t.id === triggerTabId) ? url : t.url;
		if (tabUrl && matchDomain(tabUrl, matchingRule.domain)) {
			matchCount++;
		}
	}

	if (matchCount > matchingRule.limit) {
		return matchingRule;
	}
	return null;
};

const playNotificationSound = async () => {
	try {
		await chrome.offscreen.createDocument({
			url: 'offscreen.html',
			reasons: ['AUDIO_PLAYBACK'],
			justification: 'Play notification sound when tab limit is exceeded'
		});
	} catch (err) {
		// Ignore if already exists
	}
	try {
		await chrome.runtime.sendMessage({
			action: 'play_sound',
			file: 'universfield-new-notification-07-210334.mp3'
		});
	} catch (err) {
		console.warn('Failed to send play_sound message:', err);
	}
};

const handleSiteLimitViolation = async (tab, rule) => {
	try {
		await chrome.tabs.remove(tab.id);
	} catch (err) {
		console.warn(`Tab ${tab.id} could not be closed:`, err.message || err);
	}

	const options = await getOptions();
	if (options.displayAlert) {
		await i18n.init();
		const title = i18n.t("siteLimitAlertTitle") || "Site Limit Reached";
		const message = i18n.t("siteLimitAlertMessage", { limit: rule.limit, domain: rule.domain }) || 
			`You cannot open more than ${rule.limit} tabs for ${rule.domain}.`;

		await chrome.notifications.create(`site-limit-alert-${Date.now()}`, {
			type: "basic",
			iconUrl: "icons/128.png",
			title: title,
			message: message,
			priority: 2
		});
		await playNotificationSound();
	}
};

// only resolves if there are too many tabs
const detectTooManyTabsInWindow = async (options) => {
	if (options.maxWindow < 1) return null;
	const tabs = await tabQuery(options, { currentWindow: true });
	if (tabs.length > options.maxWindow) {
		return "window";
	}
	return null;
};

// only resolves if there are too many tabs
const detectTooManyTabsInTotal = async (options) => {
	if (options.maxTotal < 1) return null;
	const tabs = await tabQuery(options);
	if (tabs.length > options.maxTotal) {
		return "total";
	}
	return null;
};

// get user options from storage
const getOptions = async () => {
	const defaults = await chrome.storage.sync.get("defaultOptions");
	return await chrome.storage.sync.get(defaults.defaultOptions);
};

const displayAlert = async (options, place) => {
	if (!options.displayAlert) return;

	await i18n.init();

	const capitalizeFirstLetter = (string) => {
		return string[0].toUpperCase() + string.slice(1);
	};

	const replacer = (match, p1) => {
		switch (p1) {
			case "place":
			case "which": // backwards compatibility
				return place === "window" ? i18n.t("placeholderPlaceWindow") || "one window" : i18n.t("placeholderPlaceTotal") || "total";

			case "maxPlace":
			case "maxWhich": // backwards compatibility
				return options["max" + capitalizeFirstLetter(place)];

			default:
				return options[p1] || "?";
		}
	};

	const renderedMessage = options.alertMessage.replace(
		/{\s*(\S+)\s*}/g,
		replacer
	);

	// Since alert() is not allowed in MV3 Service Workers, we use Chrome Notifications API.
	await chrome.notifications.create("tab-limiter-alert", {
		type: "basic",
		iconUrl: "icons/128.png",
		title: i18n.t("tabLimiterAlertTitle"),
		message: renderedMessage,
		priority: 2
	});
	await playNotificationSound();
};

// Helper for session storage to maintain state across service worker restarts
const getSessionData = async () => {
	return await chrome.storage.session.get({
		tabCount: -1,
		previousTabCount: -1,
		amountOfTabsCreated: -1,
		passes: 0,
		tempTabs: {} // format: { tabId: expireTimestamp }
	});
};

const setSessionData = async (data) => {
	await chrome.storage.session.set(data);
};

const updateTabCount = async () => {
	const tabs = await chrome.tabs.query({});
	const session = await getSessionData();

	if (tabs.length === session.tabCount) {
		return session.amountOfTabsCreated;
	}

	const previousTabCount = session.tabCount;
	const tabCount = tabs.length;
	const amountOfTabsCreated = ~previousTabCount ? tabCount - previousTabCount : 0;

	await setSessionData({
		tabCount,
		previousTabCount,
		amountOfTabsCreated
	});

	return amountOfTabsCreated;
};

const handleExceedTabs = async (tab, options, place) => {
	try {
		if (options.exceedTabNewWindow && place === "window") {
			await chrome.windows.create({ tabId: tab.id, focused: true });
		} else {
			await chrome.tabs.remove(tab.id);
		}
	} catch (err) {
		console.warn(`Tab ${tab.id} could not be closed or moved:`, err.message || err);
	}
};

const injectTitleCountdown = async (tabId, expireTimestamp) => {
	try {
		await chrome.scripting.executeScript({
			target: { tabId },
			func: (expireTimestamp, tabId) => {
				if (window.__tempTabInterval) {
					clearInterval(window.__tempTabInterval);
				}
				if (!window.__originalTitle) {
					window.__originalTitle = document.title;
				}

				const updateTitle = () => {
					const remainingMs = expireTimestamp - Date.now();
					if (remainingMs <= 0) {
						clearInterval(window.__tempTabInterval);
						if (window.__titleObserver) {
							window.__titleObserver.disconnect();
						}
						return;
					}
					
					const remainingSec = Math.ceil(remainingMs / 1000);
					
					// Send tick message to background script to update badge in seconds
					if (remainingSec < 60) {
						chrome.runtime.sendMessage({
							action: "tempTabTick",
							tabId: tabId,
							remainingMs: remainingMs
						});
					}

					const minutes = Math.floor(remainingSec / 60);
					const seconds = remainingSec % 60;
					const pad = (n) => n.toString().padStart(2, '0');
					const prefix = `[${pad(minutes)}:${pad(seconds)}] `;
					
					if (window.__titleObserver) window.__titleObserver.disconnect();
					document.title = prefix + window.__originalTitle;
					if (window.__titleObserver) {
						const titleEl = document.querySelector('title');
						if (titleEl) {
							window.__titleObserver.observe(titleEl, { subtree: true, characterData: true, childList: true });
						}
					}
				};

				const titleEl = document.querySelector('title');
				if (titleEl && !window.__titleObserver) {
					window.__titleObserver = new MutationObserver(() => {
						const currentTitle = document.title;
						if (!currentTitle.startsWith('[')) {
							window.__originalTitle = currentTitle;
						}
					});
					window.__titleObserver.observe(titleEl, { subtree: true, characterData: true, childList: true });
				}

				window.__tempTabInterval = setInterval(updateTitle, 1000);
				updateTitle();
			},
			args: [expireTimestamp, tabId]
		});
	} catch (err) {
		console.log(`Could not inject countdown to tab ${tabId}:`, err.message || err);
	}
};

const handleTabCreated = async (tab) => {
	const options = await getOptions();
	
	// Check site limits first
	if (options.siteLimits && options.siteLimits.length > 0 && tab.url) {
		const violation = await checkSiteLimitViolation(tab.url, options.siteLimits, tab.id);
		if (violation) {
			await handleSiteLimitViolation(tab, violation);
			return;
		}
	}
	
	const [windowViolation, totalViolation] = await Promise.all([
		detectTooManyTabsInWindow(options),
		detectTooManyTabsInTotal(options)
	]);

	const place = windowViolation || totalViolation;
	if (!place) return;

	const createdCount = await updateTabCount();
	const session = await getSessionData();

	// If this tab gets a pass, don't alert about it or remove it
	if (session.passes > 0) {
		await setSessionData({ passes: session.passes - 1 });
		return;
	}

	const activeTempTabCount = Object.keys(session.tempTabs || {}).length;
	const maxTempTabs = parseInt(options.maxTempTabs, 10) || 5;

	await i18n.init();

	if (options.allowTempTabs && activeTempTabCount < maxTempTabs) {
		const duration = parseFloat(options.tempTabDuration) || 10;
		const expireTimestamp = Date.now() + duration * 60000;
		
		// Save temporary tab expiration to session storage
		const tempTabs = { ...session.tempTabs, [tab.id]: expireTimestamp };
		await setSessionData({ tempTabs });

		// Schedule alarm to remove this tab later
		await chrome.alarms.create(`temp-tab-${tab.id}`, { delayInMinutes: duration });
		
		// Ensure badge update ticker is active
		const tickerAlarm = await chrome.alarms.get("badge-ticker");
		if (!tickerAlarm) {
			await chrome.alarms.create("badge-ticker", { periodInMinutes: 1 });
		}

		await chrome.notifications.create(`temp-tab-created-${tab.id}`, {
			type: "basic",
			iconUrl: "icons/128.png",
			title: i18n.t("tempTabCreatedTitle"),
			message: i18n.t("tempTabCreatedMessage", { duration }),
			priority: 1
		});

		// Inject live countdown timer in the tab title
		await injectTitleCountdown(tab.id, expireTimestamp);

		await app.update();
		return; // Allow the tab to stay open for now
	}

	// If temporary tabs are enabled but limit is reached, notify and close tab
	if (options.allowTempTabs && activeTempTabCount >= maxTempTabs) {
		await chrome.notifications.create("temp-tab-limit-reached", {
			type: "basic",
			iconUrl: "icons/128.png",
			title: i18n.t("tempTabLimitReachedTitle"),
			message: i18n.t("tempTabLimitReachedMessage", { max: maxTempTabs }),
			priority: 2
		});
		await playNotificationSound();
	} else {
		await displayAlert(options, place); // Alert about opening too many tabs
	}

	if (createdCount === 1) {
		// If exactly one tab was created, remove this tab
		await handleExceedTabs(tab, options, place);
		await app.update();
	} else if (createdCount > 1) {
		// If more than one tab was created, let the rest pass
		await setSessionData({ passes: createdCount - 1 });
	} else if (createdCount === -1) {
		// If tab removal just happened and user still spammed, remove this tab too
		await handleExceedTabs(tab, options, place);
		await app.update();
	}
};

// Alarm listener to close expired temporary tabs and tick down the badge
chrome.alarms.onAlarm.addListener(async (alarm) => {
	if (alarm.name === "badge-ticker") {
		await app.update();
		return;
	}

	if (alarm.name.startsWith("temp-tab-")) {
		const tabIdStr = alarm.name.slice("temp-tab-".length);
		const tabId = parseInt(tabIdStr, 10);
		if (!isNaN(tabId)) {
			try {
				await chrome.tabs.remove(tabId);
				await i18n.init();
				await chrome.notifications.create(`temp-tab-closed-${tabId}`, {
					type: "basic",
					iconUrl: "icons/128.png",
					title: i18n.t("tempTabClosedTitle"),
					message: i18n.t("tempTabClosedMessage"),
					priority: 1
				});
			} catch (err) {
				console.log(`Failed to close temp tab ${tabId}:`, err.message || err);
			}
		}
	}
});

// Listener to clean up alarms when temporary tabs are closed manually
chrome.tabs.onRemoved.addListener(async (tabId) => {
	await chrome.alarms.clear(`temp-tab-${tabId}`);
	
	const session = await getSessionData();
	if (session.tempTabs && session.tempTabs[tabId]) {
		delete session.tempTabs[tabId];
		await setSessionData({ tempTabs: session.tempTabs });
	}

	// If no more temporary tabs, clear the ticker alarm
	if (!session.tempTabs || Object.keys(session.tempTabs).length === 0) {
		await chrome.alarms.clear("badge-ticker");
	}
	
	await app.update();
});

// Re-inject countdown when tab finishes loading/navigating
chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
	if (changeInfo.status === "complete") {
		const session = await getSessionData();
		const expireTimestamp = session.tempTabs[tabId];
		if (expireTimestamp) {
			const remainingMs = expireTimestamp - Date.now();
			if (remainingMs > 0) {
				await injectTitleCountdown(tabId, expireTimestamp);
			}
		}
	}

	if (changeInfo.url) {
		const options = await getOptions();
		if (options.siteLimits && options.siteLimits.length > 0) {
			const violation = await checkSiteLimitViolation(changeInfo.url, options.siteLimits, tabId);
			if (violation) {
				await handleSiteLimitViolation(tab, violation);
			}
		}
	}
});

// Message listener to receive second-by-second updates for active temporary tab under 1 minute
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
	if (message.action === 'sound_finished') {
		chrome.offscreen.closeDocument().catch(() => {});
	}
	if (message.action === "tempTabTick") {
		// Only update badge if the ticking tab is the active tab
		chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
			const activeTab = tabs[0];
			if (activeTab && activeTab.id === message.tabId) {
				const remainingSec = Math.ceil(message.remainingMs / 1000);
				if (remainingSec > 0 && remainingSec < 60) {
					chrome.action.setBadgeText({ text: `${remainingSec}s` });
					chrome.action.setBadgeBackgroundColor({ color: "#FF0000" }); // Red color for final 60s
				}
			}
		});
	}
});

const app = {
	init: async function() {
		await i18n.init();

		await chrome.storage.sync.set({
			defaultOptions: {
				maxTotal: 50,
				maxWindow: 20,
				exceedTabNewWindow: false,
				allowTempTabs: false,
				tempTabDuration: 10,
				maxTempTabs: 5,
				displayAlert: true,
				countPinnedTabs: false,
				displayBadge: false,
				alertMessage: i18n.t("defaultAlertMessage") || "You decided not to open more than {maxPlace} tabs in {place}",
				language: "en",
				siteLimits: []
			}
		});

		// Event handlers
		chrome.tabs.onCreated.addListener(handleTabCreated);
		chrome.tabs.onActivated.addListener(app.update); // Update badge when active tab changes

		// Update Badge when…
		chrome.windows.onFocusChanged.addListener(app.update);
		chrome.tabs.onCreated.addListener(app.update);
		chrome.tabs.onRemoved.addListener(app.update);
		chrome.tabs.onUpdated.addListener(app.update);
	},
	update: async () => {
		await updateTabCount();
		const options = await getOptions();
		await updateBadge(options);
	}
};

app.init();
app.update();

// Update badge when options change
chrome.storage.onChanged.addListener(async (changes, namespace) => {
	if (namespace === "sync") {
		await app.update();
	}
});
