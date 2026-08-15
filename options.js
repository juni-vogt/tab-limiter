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

	const options = values;

	await chrome.storage.sync.set(options);

	// Update status to let user know options were saved.
	const status = document.getElementById('status');
	status.className = 'notice';
	status.textContent = 'Options saved.';
	setTimeout(() => {
		status.className += ' invisible';
	}, 100);

	await updateBadge(options);
};

// Restores select box and checkbox state using the preferences
// stored in chrome.storage.
const restoreOptions = async () => {
	const defaults = await chrome.storage.sync.get("defaultOptions");
	const options = await chrome.storage.sync.get(defaults.defaultOptions);

	for (let i = 0; i < $inputs.length; i++) {
		const input = $inputs[i];
		const valueType = input.type === "checkbox" ? "checked" : "value";
		input[valueType] = options[input.id];
	}
};

document.addEventListener('DOMContentLoaded', async () => {
	$inputs = document.querySelectorAll('#options input');
	await restoreOptions();

	const onChangeInputs = document.querySelectorAll('#options [type="checkbox"], #options [type="number"]');
	const onKeyupInputs = document.querySelectorAll('#options [type="text"], #options [type="number"]');

	for (let i = 0; i < onChangeInputs.length; i++) {
		onChangeInputs[i].addEventListener('change', saveOptions);
	}
	for (let i = 0; i < onKeyupInputs.length; i++) {
		onKeyupInputs[i].addEventListener('keyup', saveOptions);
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
