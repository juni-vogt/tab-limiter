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
	if (!options.displayBadge) {
		await chrome.action.setBadgeText({ text: "" });
		return;
	}

	const [remWindow, remTotal] = await Promise.all([
		windowRemaining(options),
		totalRemaining(options)
	]);
	
	const minRemaining = Math.min(remWindow, remTotal);
	await chrome.action.setBadgeText({
		text: minRemaining.toString()
	});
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

	const capitalizeFirstLetter = (string) => {
		return string[0].toUpperCase() + string.slice(1);
	};

	const replacer = (match, p1) => {
		switch (p1) {
			case "place":
			case "which": // backwards compatibility
				return place === "window" ? "one window" : "total";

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
		title: "Tab Limiter",
		message: renderedMessage,
		priority: 2
	});
};

// Helper for session storage to maintain state across service worker restarts
const getSessionData = async () => {
	return await chrome.storage.session.get({
		tabCount: -1,
		previousTabCount: -1,
		amountOfTabsCreated: -1,
		passes: 0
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

const handleTabCreated = async (tab) => {
	const options = await getOptions();
	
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

	if (options.allowTempTabs) {
		const duration = parseFloat(options.tempTabDuration) || 10;
		await chrome.alarms.create(`temp-tab-${tab.id}`, { delayInMinutes: duration });
		
		await chrome.notifications.create(`temp-tab-created-${tab.id}`, {
			type: "basic",
			iconUrl: "icons/128.png",
			title: "Temporary Tab Allowed",
			message: `You opened a temporary tab that will be closed in ${duration} minute(s).`,
			priority: 1
		});
		return; // Allow the tab to stay open for now
	}

	await displayAlert(options, place); // Alert about opening too many tabs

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

// Alarm listener to close expired temporary tabs
chrome.alarms.onAlarm.addListener(async (alarm) => {
	if (alarm.name.startsWith("temp-tab-")) {
		const tabIdStr = alarm.name.slice("temp-tab-".length);
		const tabId = parseInt(tabIdStr, 10);
		if (!isNaN(tabId)) {
			try {
				await chrome.tabs.remove(tabId);
				await chrome.notifications.create(`temp-tab-closed-${tabId}`, {
					type: "basic",
					iconUrl: "icons/128.png",
					title: "Temporary Tab Closed",
					message: "The temporary tab duration expired, and the tab was closed.",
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
});

const app = {
	init: async function() {
		await chrome.storage.sync.set({
			defaultOptions: {
				maxTotal: 50,
				maxWindow: 20,
				exceedTabNewWindow: false,
				allowTempTabs: false,
				tempTabDuration: 10,
				displayAlert: true,
				countPinnedTabs: false,
				displayBadge: false,
				alertMessage: "You decided not to open more than {maxPlace} tabs in {place}"
			}
		});

		// Event handlers
		chrome.tabs.onCreated.addListener(handleTabCreated);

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
