const i18n = {
	locale: 'en',
	translations: {},

	init: async () => {
		// Get language from sync storage
		const settings = await chrome.storage.sync.get({ language: 'en' });
		i18n.locale = settings.language || 'en';

		try {
			// Fetch the translation file
			const url = chrome.runtime.getURL(`locales/${i18n.locale}.json`);
			const response = await fetch(url);
			i18n.translations = await response.json();
		} catch (err) {
			console.error(`Failed to load translation for locale: ${i18n.locale}`, err);
			i18n.translations = {};
		}
	},

	t: (key, placeholders = {}) => {
		let val = i18n.translations[key] || key;
		for (const [k, v] of Object.entries(placeholders)) {
			val = val.replace(new RegExp(`{${k}}`, 'g'), v);
		}
		return val;
	},

	translatePage: async () => {
		if (typeof document === 'undefined') return;

		await i18n.init();

		const elements = document.querySelectorAll('[data-i18n]');
		for (const el of elements) {
			const key = el.getAttribute('data-i18n');
			const val = i18n.t(key);
			if (val !== key) {
				if (el.tagName === 'INPUT' && (el.type === 'text' || el.type === 'button' || el.placeholder)) {
					if (el.placeholder) {
						el.placeholder = val;
					} else {
						el.value = val;
					}
				} else {
					el.innerHTML = val;
				}
			}
		}

		// Update document layout orientation
		document.documentElement.dir = i18n.locale === 'ar' ? 'rtl' : 'ltr';
		document.documentElement.lang = i18n.locale;
	}
};
