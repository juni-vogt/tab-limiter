chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
	if (message.action === 'play_sound') {
		const audio = new Audio(message.file);
		audio.play()
			.then(() => {
				audio.onended = () => {
					chrome.runtime.sendMessage({ action: 'sound_finished' });
				};
				sendResponse({ success: true });
			})
			.catch(err => {
				console.error('Failed to play audio:', err);
				chrome.runtime.sendMessage({ action: 'sound_finished' });
				sendResponse({ success: false, error: err.message });
			});
		return true;
	}
});
