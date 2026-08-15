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

// ----------------------------------------------------------------------------

let $inputs;

// Saves options to chrome.storage
const saveOptions = async () => {
	const values = {};

	for (let i = 0; i < $inputs.length; i++) {
		const input = $inputs[i];
		const value = input.type === "checkbox" ? input.checked : input.value;
		values[input.id] = value;
	}

	// Save selected language as well
	const langSelect = document.getElementById('language-selector');
	values['language'] = langSelect.value;

	const options = values;

	await chrome.storage.sync.set(options);

	// Update status to let user know options were saved (dynamically localized)
	const status = document.getElementById('status');
	status.className = 'notice';
	status.textContent = i18n.t('statusSaved');
	setTimeout(() => {
		status.className += ' invisible';
	}, 100);

	await updateBadge(options);
};

const renderSiteLimits = async () => {
	await i18n.init();
	const defaults = await chrome.storage.sync.get("defaultOptions");
	const options = await chrome.storage.sync.get(defaults.defaultOptions);
	const siteLimits = options.siteLimits || [];

	const listContainer = document.getElementById('site-limits-list');
	if (!listContainer) return;

	listContainer.innerHTML = '';

	if (siteLimits.length === 0) {
		return;
	}

	const unitText = i18n.t('siteLimitUnit') || 'tabs';
	const deleteText = i18n.t('deleteBtn') || 'Delete';

	siteLimits.forEach((rule, index) => {
		const item = document.createElement('div');
		item.className = 'site-limit-item';

		const domainSpan = document.createElement('span');
		domainSpan.className = 'site-domain';
		domainSpan.textContent = rule.domain;

		const limitSpan = document.createElement('span');
		limitSpan.className = 'site-limit-val';
		limitSpan.textContent = `${rule.limit} ${unitText}`;

		const deleteBtn = document.createElement('button');
		deleteBtn.className = 'delete-btn';
		deleteBtn.textContent = deleteText;
		deleteBtn.addEventListener('click', async () => {
			await deleteSiteLimit(index);
		});

		item.appendChild(domainSpan);
		item.appendChild(limitSpan);
		item.appendChild(deleteBtn);
		listContainer.appendChild(item);
	});
};

const deleteSiteLimit = async (index) => {
	const defaults = await chrome.storage.sync.get("defaultOptions");
	const options = await chrome.storage.sync.get(defaults.defaultOptions);
	const siteLimits = options.siteLimits || [];

	siteLimits.splice(index, 1);
	await chrome.storage.sync.set({ siteLimits });
	await renderSiteLimits();
};

const addSiteLimit = async () => {
	const domainInput = document.getElementById('new-site-domain');
	const limitInput = document.getElementById('new-site-limit');
	if (!domainInput || !limitInput) return;

	let domain = domainInput.value.trim().toLowerCase();
	if (!domain) {
		alert(i18n.t('invalidDomainAlert') || 'Please enter a valid domain name.');
		return;
	}

	try {
		if (domain.includes('://')) {
			domain = new URL(domain).hostname;
		} else if (domain.includes('/')) {
			domain = domain.split('/')[0];
		}
	} catch (e) {}

	if (domain.includes(' ') || domain.length < 3) {
		alert(i18n.t('invalidDomainAlert') || 'Please enter a valid domain name.');
		return;
	}

	const limit = parseInt(limitInput.value, 10);
	if (isNaN(limit) || limit < 1) return;

	const defaults = await chrome.storage.sync.get("defaultOptions");
	const options = await chrome.storage.sync.get(defaults.defaultOptions);
	const siteLimits = options.siteLimits || [];

	const existingIndex = siteLimits.findIndex(r => r.domain === domain);
	if (existingIndex > -1) {
		siteLimits[existingIndex].limit = limit;
	} else {
		siteLimits.push({ domain, limit });
	}

	await chrome.storage.sync.set({ siteLimits });
	domainInput.value = '';
	limitInput.value = '2';
	await renderSiteLimits();
};

// Restores options state using the preferences stored in chrome.storage
const restoreOptions = async () => {
	const defaults = await chrome.storage.sync.get("defaultOptions");
	const options = await chrome.storage.sync.get(defaults.defaultOptions);

	// Restore input values
	for (let i = 0; i < $inputs.length; i++) {
		const input = $inputs[i];
		const valueType = input.type === "checkbox" ? "checked" : "value";
		input[valueType] = options[input.id];
	}

	// Restore language selector
	const langSelect = document.getElementById('language-selector');
	if (langSelect) {
		langSelect.value = options['language'] || 'en';
	}

	await renderSiteLimits();
};

document.addEventListener('DOMContentLoaded', async () => {
	$inputs = document.querySelectorAll('#options input');
	await restoreOptions();
	
	// Translate the page on load
	await i18n.translatePage();

	const onChangeInputs = document.querySelectorAll('#options [type="checkbox"], #options [type="number"]');
	const onKeyupInputs = document.querySelectorAll('#options [type="text"], #options [type="number"]');

	for (let i = 0; i < onChangeInputs.length; i++) {
		onChangeInputs[i].addEventListener('change', saveOptions);
	}
	for (let i = 0; i < onKeyupInputs.length; i++) {
		onKeyupInputs[i].addEventListener('keyup', saveOptions);
	}

	// Language dropdown listener
	const langSelect = document.getElementById('language-selector');
	if (langSelect) {
		langSelect.addEventListener('change', async () => {
			await saveOptions();
			// Re-translate the DOM immediately
			await i18n.translatePage();
			await renderSiteLimits();
		});
	}

	// Site Limits listeners
	const addBtn = document.getElementById('add-site-limit-btn');
	if (addBtn) {
		addBtn.addEventListener('click', addSiteLimit);
	}

	const domainInput = document.getElementById('new-site-domain');
	const limitInput = document.getElementById('new-site-limit');
	if (domainInput) {
		domainInput.addEventListener('keydown', (e) => {
			if (e.key === 'Enter') addSiteLimit();
		});
	}
	if (limitInput) {
		limitInput.addEventListener('keydown', (e) => {
			if (e.key === 'Enter') addSiteLimit();
		});
	}

	// show special message
	if (!localStorage.getItem('readMessage') && (new Date() < new Date('09-20-2020'))) {
		const messageEl = document.querySelector('.message');
		if (messageEl) {
			messageEl.classList.remove('hidden');
		}
		setTimeout(() => {
			localStorage.setItem('readMessage', true);
		}, 2000);
	}
});
