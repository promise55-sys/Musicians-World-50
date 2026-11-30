'use strict';

const byId = (id) => document.getElementById(id);
const MAX_PROFILE_PHOTO_SIZE = 5 * 1024 * 1024;
const MAX_PROFILE_PHOTO_UPLOAD_SIZE = 3 * 1024 * 1024;
const DEFAULT_ADMIN_PUBLIC_NAME = 'Musicians World Admin';
const DEFAULT_ADMIN_PUBLIC_BIO = "I'm a musician and drummer who enjoys building strong rhythms and collaborating with other artists. Musicians World is a place for musicians to connect, share ideas, and discover opportunities to grow. I'm glad you're here - let's keep making music together.";
const loginView = byId('loginView');
const appView = byId('appView');
const steps = { setup: byId('setupStep'), login: byId('passwordStep'), signup: byId('signupStep'), recovery: byId('recoveryStep') };
let csrfToken = '';
let currentAccount = null;
let pendingGoogleCredential = '';
let recoveryCodeAcknowledgementPending = false;
let initialSetupRequired = false;
let signingKey = null;
let recoveryResendTimer = null;
let googleSignInClientId = '';
let googleSignInNonce = '';
let languageChosenBeforeSignIn = false;
const mobileMode = location.pathname === '/mobile' || location.pathname.startsWith('/mobile/') || new URLSearchParams(location.search).get('mobile') === '1';
let communityData = { posts: [], replies: [], gigs: [], musicians: [], tracks: [], comments: [], bookingRequests: [], profile: {}, adminProfile: null, user: null };
let chatMembershipLoaded = false;
let chatJoined = false;
let chatMembers = [];
let chatMembershipLastFetched = 0;
let chatSummaryLastFetched = 0;
let activeDirectChatId = null;
let renderedChatKey = '';
let renderedChatSignature = '';
let chatMessageLoadToken = 0;
let communityCall = null;
let callInboxTimer = null;
let callEventsTimer = null;
let callHeartbeatTimer = null;
let pendingIncomingCall = null;
let voiceRecorder = null;
let voiceRecordingStream = null;
let voiceRecordingChunks = [];
let voiceRecordingTimer = null;
let paymentVerificationStarted = '';
let detectedCountry = '';
let worldTimeZoneId = '';
const countryCodesByName = new Map();
const countryNamesByCode = new Map();

function setPreferredLanguage(language) {
	const supported = ['en', 'es', 'fr', 'pt', 'sw'];
	const selected = supported.includes(language) ? language : 'en';
	window.MWLocale?.apply(selected);
	document.documentElement.lang = selected;
	localStorage.setItem('mw-language', selected);
	for (const id of ['introLanguage', 'headerLanguage', 'profileLanguage']) {
		const select = byId(id);
		if (select) select.value = selected;
	}

	localizeCountryOptions();
}

const savedLanguage = localStorage.getItem('mw-language');
const browserLanguage = navigator.language?.slice(0, 2);
setPreferredLanguage(savedLanguage || (['en', 'es', 'fr', 'pt', 'sw'].includes(browserLanguage) ? browserLanguage : 'en'));

function setStep(name) {
	if (!loginView) return;
	Object.entries(steps).forEach(([key, section]) => {
		if (!section) return;
		section.hidden = key !== name;
		section.classList.remove('auth-step-enter');
		if (key === name) requestAnimationFrame(() => {
			if (!section.hidden) section.classList.add('auth-step-enter');
		});
	});
	const modeSwitch = byId('authModeSwitch');
	if (modeSwitch) {
		modeSwitch.hidden = name !== 'login' && name !== 'signup';
		for (const button of modeSwitch.querySelectorAll('[data-auth-mode]')) {
			button.setAttribute('aria-pressed', String(button.dataset.authMode === name));
		}
	}
	loginView.hidden = false;
	if (appView) appView.hidden = true;
}

function startRecoveryResendCooldown() {
	const button = byId('resendRecoveryButton');
	if (!button) return;
	if (recoveryResendTimer) clearTimeout(recoveryResendTimer);
	button.disabled = true;
	recoveryResendTimer = setTimeout(() => {
		button.disabled = false;
		recoveryResendTimer = null;
	}, 60_000);
}

function clearRecoveryResendCooldown() {
	if (recoveryResendTimer) clearTimeout(recoveryResendTimer);
	recoveryResendTimer = null;
	const button = byId('resendRecoveryButton');
	if (button) button.disabled = false;
}

function formatAccountDate(value) {
	if (!value) return '—';
	const text = String(value);
	const date = new Date(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(text) ? `${text.replace(' ', 'T')}Z` : text);
	return Number.isNaN(date.getTime()) ? '—' : new Intl.DateTimeFormat(communityData.profile?.language || 'en', { dateStyle: 'medium', timeStyle: 'short' }).format(date);
}

function roleLabel(role) {
	const label = role === 'admin' ? 'Admin' : role === 'staff' ? 'Customer service' : 'Member';
	return window.MWLocale?.translate(label) || label;
}

function memberTypeLabel(type) {
	const label = ({ viewer: 'Viewer', singer: 'Singer / vocalist', instrumentalist: 'Instrumentalist', seller: 'Instrument and gear seller' })[type] || 'Viewer';
	return window.MWLocale?.translate(label) || label;
}

function updateMemberDashboard(user, profile = {}) {
	if (!user || user.role !== 'viewer') return;
	const musician = ['singer', 'instrumentalist', 'seller'].includes(profile.member_type);
	const dashboard = byId('userDashboard');
	if (dashboard) dashboard.dataset.memberKind = musician ? 'musician' : 'viewer';

	const content = musician ? {
		label: 'Musician',
		tab: 'Musician dashboard',
		description: 'Share your music, meet collaborators, find gigs, and grow your musician profile.',
		access: 'Musician',
		roleDescription: 'Member access: discover, share, listen, and connect.',
		actions: [
			{ tab: 'listen', title: 'Share your sound', description: 'Publish a track for the community.' },
			{ tab: 'gigs', title: 'Find your next stage', description: 'Explore gigs and collaborations.' },
			{ tab: 'musicians', title: 'Build your profile', description: 'Show the community what you play.' },
		],
	} : {
		label: 'Viewer',
		tab: 'Viewer dashboard',
		description: 'Discover music, meet musicians, explore opportunities, and join community conversations.',
		access: 'Viewer',
		roleDescription: 'Member access: discover, share, listen, and connect.',
		actions: [
			{ tab: 'feed', title: 'Join the conversation', description: 'Share ideas and connect with members.' },
			{ tab: 'listen', title: 'Discover new music', description: 'Listen to tracks from the community.' },
			{ tab: 'gigs', title: 'Explore opportunities', description: 'Browse gigs and collaborations.' },
		],
	};
	const translate = (text) => window.MWLocale?.translate(text) || text;
	const roleBadge = byId('roleBadge');
	if (roleBadge) {
		roleBadge.textContent = translate(content.label);
		roleBadge.title = musician ? 'Musician community member' : 'Viewer community member';
	}
	const roleDescription = byId('roleDescription');
	if (roleDescription) roleDescription.textContent = translate(content.roleDescription);
	const dashboardTab = byId('personalDashboardTab');
	if (dashboardTab) dashboardTab.textContent = translate(content.tab);
	const eyebrow = byId('personalDashboardEyebrow');
	if (eyebrow) eyebrow.textContent = translate(content.tab);
	const description = byId('personalDashboardDescription');
	if (description) description.textContent = translate(content.description);
	const access = byId('userDashboardRole');
	if (access) access.textContent = translate(content.access);
	const cards = document.querySelectorAll('#userDashboard .dashboard-action-card');
	content.actions.forEach((action, index) => {
		const card = cards[index];
		if (!card) return;
		card.dataset.openCommunityTab = action.tab;
		const title = card.querySelector('strong');
		const detail = card.querySelector('small');
		if (title) title.textContent = translate(action.title);
		if (detail) detail.textContent = translate(action.description);
	});
}

function avatarIcon(preset) {
	return ({ guitar: '🎸', microphone: '🎤', drums: '🥁', keyboard: '🎹', notes: '🎵' })[preset] || '🎸';
}

function countryFlag(code) {
	const normalized = String(code || '').toUpperCase();
	return /^[A-Z]{2}$/.test(normalized)
		? String.fromCodePoint(...[...normalized].map((letter) => letter.charCodeAt(0) + 127397))
		: '';
}

function updateSeasonalTheme(user) {
	const southernCountries = new Set(['AR', 'AU', 'BO', 'BR', 'BW', 'CL', 'FJ', 'LS', 'MG', 'MU', 'MZ', 'NA', 'NZ', 'PY', 'PE', 'ZA', 'SZ', 'UY', 'ZM', 'ZW']);
	const month = new Date().getMonth();
	const christmas = month === 11 && new Date().getDate() <= 26;
	const southern = southernCountries.has(String(user.countryCode || '').toUpperCase());
	const northSeason = month <= 1 || month === 11 ? 'winter' : month <= 4 ? 'spring' : month <= 7 ? 'summer' : 'autumn';
	const opposite = { winter: 'summer', spring: 'autumn', summer: 'winter', autumn: 'spring' };
	const season = christmas ? 'christmas' : southern ? opposite[northSeason] : northSeason;
	const label = christmas ? 'Christmas season' : `${season[0].toUpperCase()}${season.slice(1)} season`;
	const workspace = byId('appView');
	const status = byId('seasonStatus');
	if (workspace) workspace.dataset.season = season;
	if (status) {
		status.textContent = `Now: ${label}`;
		status.title = `Detected from your registration country: ${user.country || 'not provided'}`;
	}
	const key = `mw-season:${Number(user.id)}`;
	const previous = localStorage.getItem(key);
	localStorage.setItem(key, season);
	if (previous && previous !== season && status) status.dataset.changed = 'true';
	else if (status) delete status.dataset.changed;
}

function localizedCountryName(code, fallback) {
	if (!code) return fallback;
	try { return new Intl.DisplayNames([window.MWLocale?.language || 'en'], { type: 'region' }).of(code) || fallback; }
	catch { return fallback; }
}

const heroPromoVideos = [
	{ title: 'Featured gospel concert', channel: 'Musicians World', category: 'Live gospel', description: 'A locally hosted concert clip, ready to play right here.' },
	{ title: 'The Praise · Live', channel: 'Diana Hamilton Official', category: 'Ghanaian gospel', description: 'A powerful live praise moment with Diana Hamilton and Sofo QB.', videoId: 'MrWEWiZDx9Q' },
	{ title: 'Spirit Of Praise 7 · Part 1', channel: 'Spirit Network', category: 'South African gospel', description: 'Nine live praise songs recorded in Johannesburg.', videoId: 'iDQ4TFhQ2iU' },
	{ title: 'Spirit Of Praise 7 · Part 2', channel: 'Spirit Of Praise', category: 'South African gospel', description: 'A second set of live worship performances from Spirit Of Praise.', videoId: 'QeKfk4qPARE' },
	{ title: 'The Iconic Experience', channel: 'The Icons Music Official', category: 'East African gospel', description: 'A live gospel experience featuring Kenyan and African worship music.', videoId: 'FwU99s4pfzA' },
];

function initializeHeroPromoCarousel() {
	const gallery = byId('heroPromoCarousel');
	const list = byId('heroPromoList');
	if (!gallery || !list || gallery.dataset.initialized) return;
	gallery.dataset.initialized = 'true';
	for (const promo of heroPromoVideos) {
		const card = document.createElement('article');
		card.className = 'hero-promo-card';
		const preview = document.createElement('button');
		preview.className = 'hero-promo-preview';
		preview.type = 'button';
		preview.setAttribute('aria-label', `Play ${promo.title}`);
		const thumbnail = document.createElement('img');
		thumbnail.src = promo.videoId ? `https://i.ytimg.com/vi/${encodeURIComponent(promo.videoId)}/hqdefault.jpg` : '/assets/live-stage-poster.jpg';
		thumbnail.alt = '';
		thumbnail.loading = 'lazy';
		thumbnail.decoding = 'async';
		const play = document.createElement('span');
		play.className = 'hero-promo-play';
		play.setAttribute('aria-hidden', 'true');
		play.textContent = '▶';
		preview.append(thumbnail, play);
		const details = document.createElement('div');
		details.className = 'hero-promo-details';
		addText(details, 'span', 'hero-promo-category', promo.category);
		addText(details, 'h4', '', promo.title);
		addText(details, 'p', 'hero-promo-channel', promo.channel);
		addText(details, 'p', 'hero-promo-description', promo.description);
		const watch = document.createElement('button');
		watch.className = 'hero-promo-action';
		watch.type = 'button';
		watch.textContent = 'Watch performance';
		card.append(preview, details);
		details.append(watch);
		list.append(card);
		const sourceLink = document.createElement('a');
		sourceLink.className = 'hero-promo-source';
		sourceLink.href = promo.videoId ? `https://www.youtube.com/watch?v=${encodeURIComponent(promo.videoId)}` : '/assets/live-stage.mp4';
		sourceLink.target = '_blank';
		sourceLink.rel = 'noopener noreferrer';
		sourceLink.textContent = promo.videoId ? 'Open original video' : 'Open video file';
		details.append(sourceLink);
		const startPlayback = () => {
			const player = promo.videoId ? document.createElement('iframe') : document.createElement('video');
			player.className = 'hero-promo-player';
			player.title = `Watch ${promo.title}`;
			if (promo.videoId) {
				player.src = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(promo.videoId)}?autoplay=1&rel=0&playsinline=1`;
				player.allow = 'autoplay; encrypted-media; picture-in-picture';
				player.referrerPolicy = 'strict-origin-when-cross-origin';
			} else {
				player.src = '/assets/live-stage.mp4';
				player.poster = '/assets/live-stage-poster.jpg';
				player.controls = true;
				player.playsInline = true;
				player.autoplay = true;
				player.preload = 'metadata';
			}
			preview.replaceWith(player);
			watch.disabled = true;
			watch.textContent = 'Video opened';
		};
		preview.addEventListener('click', startPlayback, { once: true });
		watch.addEventListener('click', startPlayback, { once: true });
	}
	for (const [id, direction] of [['heroPromoPrevious', -1], ['heroPromoNext', 1]]) {
		const button = byId(id);
		if (button) button.disabled = list.children.length < 2;
		button?.addEventListener('click', () => {
			const card = list.querySelector('.hero-promo-card');
			list.scrollBy({ left: direction * (card?.getBoundingClientRect().width || list.clientWidth), behavior: 'smooth' });
		});
	}
}

initializeHeroPromoCarousel();

function initializeCommunityHeroCarousel() {
	const carousel = byId('communityHeroCarousel');
	if (!carousel) return;
	const slides = [...carousel.querySelectorAll('[data-hero-slide]')];
	const dots = [...carousel.querySelectorAll('[data-hero-slide-to]')];
	const counter = byId('heroCarouselCount');
	const rotationButton = byId('heroCarouselRotation');
	if (slides.length < 2 || dots.length !== slides.length || !counter || !rotationButton) return;

	const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
	let activeIndex = 0;
	let userPaused = reducedMotion.matches;
	let pointerInside = false;
	let focusInside = false;
	let intersectsViewport = carousel.getClientRects().length > 0;
	let timer = null;

	const updateSlide = (nextIndex) => {
		activeIndex = (nextIndex + slides.length) % slides.length;
		slides.forEach((slide, index) => {
			const active = index === activeIndex;
			slide.classList.toggle('is-active', active);
			slide.setAttribute('aria-hidden', String(!active));
			slide.inert = !active;
			dots[index].setAttribute('aria-pressed', String(active));
		});
		counter.textContent = `${String(activeIndex + 1).padStart(2, '0')} / ${String(slides.length).padStart(2, '0')}`;
	};

	const syncRotation = () => {
		window.clearInterval(timer);
		const paused = userPaused || pointerInside || focusInside || document.hidden || !intersectsViewport || reducedMotion.matches;
		rotationButton.hidden = reducedMotion.matches;
		rotationButton.setAttribute('aria-pressed', String(userPaused));
		rotationButton.setAttribute('aria-label', userPaused ? 'Play carousel' : 'Pause carousel');
		rotationButton.textContent = userPaused ? 'Play' : 'Pause';
		if (!paused) timer = window.setInterval(() => updateSlide(activeIndex + 1), 7000);
	};

	const show = (index) => {
		updateSlide(index);
		syncRotation();
	};

	byId('heroCarouselPrevious')?.addEventListener('click', () => show(activeIndex - 1));
	byId('heroCarouselNext')?.addEventListener('click', () => show(activeIndex + 1));
	dots.forEach((dot) => dot.addEventListener('click', () => show(Number(dot.dataset.heroSlideTo))));
	rotationButton.addEventListener('click', () => {
		userPaused = !userPaused;
		syncRotation();
	});
	carousel.addEventListener('pointerenter', () => { pointerInside = true; syncRotation(); });
	carousel.addEventListener('pointerleave', () => { pointerInside = false; syncRotation(); });
	carousel.addEventListener('focusin', () => { focusInside = true; syncRotation(); });
	carousel.addEventListener('focusout', (event) => {
		if (!carousel.contains(event.relatedTarget)) {
			focusInside = false;
			syncRotation();
		}
	});
	document.addEventListener('visibilitychange', syncRotation);
	reducedMotion.addEventListener?.('change', (event) => {
		userPaused = event.matches;
		syncRotation();
	});
	if ('IntersectionObserver' in window) {
		const observer = new IntersectionObserver(([entry]) => {
			intersectsViewport = entry.isIntersecting;
			syncRotation();
		});
		observer.observe(carousel);
	}
	updateSlide(0);
	syncRotation();
}

initializeCommunityHeroCarousel();

function initializeWorkspaceHeaderMenu() {
	const toggle = byId('headerMenuToggle');
	const panel = byId('workspaceHeaderTools');
	if (!toggle || !panel) return;

	let compact = null;
	const synchronize = () => {
		const isCompact = window.matchMedia('(max-width: 1100px)').matches;
		toggle.hidden = !isCompact;
		if (isCompact !== compact) {
			panel.classList.remove('menu-expanded');
			toggle.setAttribute('aria-expanded', 'false');
			compact = isCompact;
		}
	};

	toggle.addEventListener('click', () => {
		const expanded = toggle.getAttribute('aria-expanded') === 'true';
		panel.classList.toggle('menu-expanded', !expanded);
		toggle.setAttribute('aria-expanded', String(!expanded));
	});
	window.addEventListener('resize', synchronize);
	synchronize();
}

initializeWorkspaceHeaderMenu();

function initializeConcertGallery() {
	const gallery = byId('concertGalleryTrack');
	if (!gallery || gallery.dataset.initialized) return;
	gallery.dataset.initialized = 'true';
	const cards = [...gallery.querySelectorAll('.concert-gallery-card')];
	const dots = byId('concertGalleryDots');
	const previous = byId('concertPrevious');
	const next = byId('concertNext');
	if (!cards.length || !dots || !previous || !next) return;
	const moments = [
		{ category: 'The audience', description: 'Feel the shared energy as a festival crowd moves with the music.' },
		{ category: 'Solo spotlight', description: 'A closer look at the lights, presence, and emotion of a live set.' },
		{ category: 'Crowd moment', description: 'A room full of listeners sharing one unforgettable chorus.' },
		{ category: 'Stage lights', description: 'Color and late-night production set the mood for this performance.' },
		{ category: 'Band chemistry', description: 'Musicians play side by side, building a sound together on stage.' },
	];
	const photoDialog = document.createElement('dialog');
	photoDialog.className = 'concert-photo-dialog';
	photoDialog.setAttribute('aria-labelledby', 'concertPhotoDialogTitle');
	const dialogContent = document.createElement('div');
	dialogContent.className = 'concert-photo-dialog-content';
	const closeDialog = document.createElement('button');
	closeDialog.className = 'concert-photo-dialog-close';
	closeDialog.type = 'button';
	closeDialog.textContent = 'Close';
	closeDialog.setAttribute('aria-label', 'Close concert photo');
	const dialogImage = document.createElement('img');
	const dialogDetails = document.createElement('div');
	dialogDetails.className = 'concert-photo-dialog-details';
	const dialogTitle = document.createElement('h2');
	dialogTitle.id = 'concertPhotoDialogTitle';
	const dialogDescription = document.createElement('p');
	dialogContent.append(closeDialog, dialogImage, dialogDetails);
	dialogDetails.append(dialogTitle, dialogDescription);
	photoDialog.append(dialogContent);
	document.body.append(photoDialog);
	let photoTrigger = null;
	closeDialog.addEventListener('click', () => photoDialog.close());
	photoDialog.addEventListener('click', (event) => {
		if (event.target === photoDialog) photoDialog.close();
	});
	photoDialog.addEventListener('close', () => photoTrigger?.focus());

	const cardPosition = (card) => card.getBoundingClientRect().left - gallery.getBoundingClientRect().left + gallery.scrollLeft;
	const activeIndex = () => {
		const left = gallery.scrollLeft;
		return cards.reduce((nearest, card, index) =>
			Math.abs(cardPosition(card) - left) < Math.abs(cardPosition(cards[nearest]) - left) ? index : nearest, 0);
	};
	const showCard = (index) => gallery.scrollTo({ left: cardPosition(cards[index]), behavior: 'smooth' });
	cards.forEach((card, index) => {
		const image = card.querySelector('img');
		const caption = card.querySelector('.concert-gallery-caption');
		const title = caption?.querySelector('h3');
		const moment = moments[index];
		if (image && caption && title && moment) {
			addText(caption, 'p', 'concert-gallery-description', moment.description);
			const viewPhoto = document.createElement('button');
			viewPhoto.className = 'concert-gallery-view';
			viewPhoto.type = 'button';
			viewPhoto.textContent = 'View photo';
			viewPhoto.setAttribute('aria-label', `View photo: ${title.textContent}`);
			viewPhoto.addEventListener('click', () => {
				photoTrigger = viewPhoto;
				dialogImage.src = image.currentSrc || image.src;
				dialogImage.alt = image.alt;
				dialogTitle.textContent = title.textContent;
				dialogDescription.textContent = moment.description;
				photoDialog.showModal();
			});
			caption.append(viewPhoto);
		}
		const dot = document.createElement('button');
		dot.type = 'button';
		dot.className = 'concert-gallery-dot';
		dot.setAttribute('aria-label', `${window.MWLocale?.translate('Go to concert photo') || 'Go to concert photo'} ${index + 1}`);
		dot.addEventListener('click', () => showCard(index));
		dots.append(dot);
	});

	const updateDots = () => {
		const selected = activeIndex();
		for (const [index, dot] of [...dots.children].entries()) {
			dot.classList.toggle('active', index === selected);
			dot.setAttribute('aria-current', index === selected ? 'true' : 'false');
		}
	};
	previous.addEventListener('click', () => showCard((activeIndex() - 1 + cards.length) % cards.length));
	next.addEventListener('click', () => showCard((activeIndex() + 1) % cards.length));
	gallery.addEventListener('scroll', updateDots, { passive: true });
	updateDots();
}

initializeConcertGallery();

document.querySelectorAll('#introLanguage, #headerLanguage, #profileLanguage').forEach((select) => select.addEventListener('change', async () => {
	if (!currentAccount) languageChosenBeforeSignIn = true;
	setPreferredLanguage(select.value);
	if (!currentAccount) return;
	try {
		const result = await request('update-language', 'POST', { language: select.value });
		communityData.profile.language = result.language;
		showMessage('accountMessage', result.message, true);
	} catch (error) {
		showMessage('accountMessage', error.message);
	}
}));

function showMessage(id, message, success = false) {
	const element = byId(id);
	element.textContent = window.MWLocale?.translate(message) || message;
	element.classList.toggle('success', success);
}

async function request(action, method = 'POST', payload = null) {
	if (location.protocol === 'file:') throw new Error('Open this app through the Node.js server at http://127.0.0.1:8001. Do not open the HTML file directly.');
	const options = { method, credentials: 'same-origin', headers: {} };
	const params = new URLSearchParams({ action });
	if (method === 'POST') {
		options.headers['Content-Type'] = 'application/json';
		options.headers['X-CSRF-Token'] = csrfToken;
		options.body = JSON.stringify(payload || {});
	} else if (payload && typeof payload === 'object') {
		for (const [key, value] of Object.entries(payload)) params.set(key, String(value));
	}
	let response;
	try {
		response = await fetch(`/api?${params}`, options);
	} catch {
		throw new Error('Cannot reach the Node.js server. In this folder, run npm.cmd install and npm.cmd start, then open http://127.0.0.1:8001.');
	}
	let result;
	try { result = await response.json(); }
	catch { throw new Error('The Node.js API is not responding. Start the app with npm.cmd start and open http://127.0.0.1:8001, not VS Code Go Live.'); }
	if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('The server returned an invalid response.');
	if (!response.ok) {
		const reference = result.requestId ? ` (Reference: ${result.requestId})` : '';
		throw new Error(`${result.error || 'The request could not be completed.'}${reference}`);
	}
	return result;
}

function formValues(form) {
	return Object.fromEntries(new FormData(form));
}

function blobToBase64(blob) {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => {
			const result = String(reader.result || '');
			const separator = result.indexOf(',');
			if (separator < 0) reject(new Error('The selected file could not be encoded.'));
			else resolve(result.slice(separator + 1));
		};
		reader.onerror = () => reject(reader.error || new Error('The selected file could not be read.'));
		reader.readAsDataURL(blob);
	});
}

async function attachProfilePhoto(values, file) {
	if (!(file instanceof File) || !file.size) return;
	if (file.size > MAX_PROFILE_PHOTO_SIZE) throw new Error('Choose a profile picture that is 5 MB or smaller.');
	if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) throw new Error('Choose a JPEG, PNG, or WebP profile picture.');
	let uploadFile = file;
	if (file.size > MAX_PROFILE_PHOTO_UPLOAD_SIZE) {
		const imageUrl = URL.createObjectURL(file);
		try {
			const image = new Image();
			image.src = imageUrl;
			await new Promise((resolve, reject) => {
				image.onload = resolve;
				image.onerror = () => reject(new Error('The profile picture could not be decoded.'));
			});
			const canvas = document.createElement('canvas');
			const context = canvas.getContext('2d');
			if (!context) throw new Error('This browser cannot process the selected profile picture.');
			let maxDimension = 2048;
			for (let attempt = 0; attempt < 8; attempt += 1) {
				const scale = Math.min(1, maxDimension / Math.max(image.naturalWidth, image.naturalHeight));
				canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
				canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
				context.fillStyle = '#fff';
				context.fillRect(0, 0, canvas.width, canvas.height);
				context.drawImage(image, 0, 0, canvas.width, canvas.height);
				for (const quality of [0.86, 0.75, 0.64, 0.52]) {
					const compressed = await new Promise((resolve, reject) => {
						canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('The profile picture could not be compressed.')), 'image/jpeg', quality);
					});
					if (compressed.size <= MAX_PROFILE_PHOTO_UPLOAD_SIZE) {
						uploadFile = compressed;
						break;
					}
				}
				if (uploadFile !== file) break;
				maxDimension = Math.floor(maxDimension * 0.8);
			}
			if (uploadFile === file) throw new Error('The selected profile picture could not be reduced enough to upload.');
		} finally {
			URL.revokeObjectURL(imageUrl);
		}
	}
	const dataUrl = await new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(String(reader.result || ''));
		reader.onerror = () => reject(new Error('The profile picture could not be read.'));
		reader.readAsDataURL(uploadFile);
	});
	values.avatarBase64 = String(dataUrl).split(',')[1] || '';
	values.avatarMime = uploadFile.type || file.type;
}

function initializeCountryOptions(countries) {
	const select = byId('signupCountry');
	if (!Array.isArray(countries) || !countries.length) throw new Error('The country list could not be loaded. Refresh the page and try again.');
	for (const country of countries) {
		countryCodesByName.set(country.name.toLocaleLowerCase('en'), country.code);
		countryNamesByCode.set(country.code, country.name);
	}
	if (!select) return;
	select.replaceChildren(new Option(window.MWLocale?.translate('Choose your country') || 'Choose your country', ''), ...countries.map(({ code, name }) => new Option(localizedCountryName(code, name), code)));
}

function localizeCountryOptions() {
	const select = byId('signupCountry');
	if (!select) return;
	for (const option of select.options) {
		if (!option.value) option.textContent = window.MWLocale?.translate('Choose your country') || 'Choose your country';
		else option.textContent = localizedCountryName(option.value, countryNamesByCode.get(option.value) || option.textContent);
	}
}

function revealSignupDetails(focusId = 'signupName') {
	const emailStep = byId('signupEmailStep');
	const detailsStep = byId('signupDetailsStep');
	if (emailStep) emailStep.hidden = true;
	if (detailsStep) detailsStep.hidden = false;
	requestAnimationFrame(() => byId(focusId)?.focus());
}

function openPendingWorldTab() {
	if (mobileMode) return null;
	try {
		const tab = window.open('about:blank', '_blank');
		if (tab) tab.opener = null;
		return tab;
	} catch { return null; }
}

function openWorldTab(tab) {
	if (mobileMode) return;
	if (tab && !tab.closed) tab.location.replace('/world.html');
}

function setWorkspaceSecurityGate(locked) {
	const gated = Boolean(locked || recoveryCodeAcknowledgementPending);
	const tabs = document.querySelector('.workspace-tabs');
	if (tabs) tabs.hidden = gated;
	const adminNav = byId('adminNavButton');
	if (adminNav) adminNav.hidden = gated || currentAccount?.role !== 'admin';
	const dashboardLink = document.querySelector('.session-actions a[href="/dashboard.html"]');
	if (dashboardLink) dashboardLink.hidden = gated;
	const worldLink = byId('worldOpenLink');
	if (worldLink) worldLink.hidden = gated || mobileMode;
}

function handleGoogleCredential(response) {
	const optionsDialog = byId('accountOptionsDialog');
	const messageId = optionsDialog?.open
		? 'accountOptionsGoogleMessage'
		: byId('signupStep').hidden ? 'googleLoginMessage' : 'googleSignupMessage';
	(async () => {
		try {
			const countryCode = byId('signupCountry')?.value || '';
			if (messageId === 'googleSignupMessage' && !countryCode) {
				showMessage(messageId, 'Choose the country you are joining from before continuing with Google.');
				revealSignupDetails('signupCountry');
				return;
			}
			pendingGoogleCredential = response.credential;
			const verificationCode = byId('googleTotpCode')?.value.trim() || '';
			const result = await request('google-login', 'POST', { credential: pendingGoogleCredential, countryCode, totpCode: verificationCode });
			if (result.pendingApproval) {
				let message = result.emailSent
					? `${result.message} A confirmation email has been sent.`
					: `${result.message} Email delivery could not be confirmed.`;
				if (!result.adminNotified) message += ' The request remains visible in the administrator dashboard.';
				pendingGoogleCredential = '';
				showMessage(messageId, message, true);
				return;
			}
			if (result.requiresTwoFactor) {
				const form = byId('googleTwoFactorForm');
				if (form) form.hidden = false;
				showMessage(messageId, result.message, true);
				byId('googleTotpCode')?.focus();
				return;
			}
			csrfToken = result.csrfToken;
			pendingGoogleCredential = '';
			byId('googleTwoFactorForm')?.reset();
			if (byId('googleTwoFactorForm')) byId('googleTwoFactorForm').hidden = true;
			showMessage(messageId, '');
			openWorkspace(result.user);
		} catch (error) {
			showMessage(messageId, error.message);
		}
	})();
}

function initializeGoogleSignIn(clientId) {
	if (!loginView) return;
	googleSignInClientId = clientId;
	const sections = [byId('googleSignInSection'), byId('googleSignupSection')].filter(Boolean);
	sections.forEach((section) => { section.hidden = !clientId; });
	const optionsSection = byId('accountOptionsGoogleSection');
	const optionsButton = byId('accountOptionsGoogleButton');
	const optionsFallback = byId('accountOptionsGoogleFallback');
	const optionsNote = byId('accountOptionsGoogleNote');
	if (optionsSection) optionsSection.hidden = false;
	if (optionsFallback) {
		optionsFallback.hidden = false;
		optionsFallback.disabled = true;
	}
	if (!clientId) {
		if (optionsNote) {
			optionsNote.textContent = 'Google sign-in is not configured for this site yet.';
			optionsNote.hidden = false;
		}
		return;
	}
	if (optionsNote) {
		optionsNote.textContent = 'Loading Google sign-in…';
		optionsNote.hidden = false;
	}

	const script = document.createElement('script');
	script.src = 'https://accounts.google.com/gsi/client';
	script.async = true;
	script.defer = true;
	script.onload = () => {
		const card = loginView.querySelector('.mobile-card, .auth-card');
		const cardStyles = card ? getComputedStyle(card) : null;
		const cardContentWidth = card && cardStyles
			? card.clientWidth - parseFloat(cardStyles.paddingLeft) - parseFloat(cardStyles.paddingRight)
			: 320;
		const buttonWidth = Math.max(200, Math.min(320, Math.floor(cardContentWidth)));
		window.google.accounts.id.initialize({ client_id: googleSignInClientId, nonce: googleSignInNonce, callback: handleGoogleCredential });
		window.google.accounts.id.renderButton(byId('googleSignInButton'), { theme: 'outline', size: 'large', text: 'continue_with', shape: 'rectangular', width: buttonWidth });
		window.google.accounts.id.renderButton(byId('googleSignupButton'), { theme: 'outline', size: 'large', text: 'continue_with', shape: 'rectangular', width: buttonWidth });
		if (optionsButton) {
			optionsButton.hidden = false;
			window.google.accounts.id.renderButton(optionsButton, { theme: 'outline', size: 'large', text: 'continue_with', shape: 'rectangular', width: buttonWidth });
		}
		if (optionsFallback) optionsFallback.hidden = true;
		if (optionsNote) optionsNote.hidden = true;
	};
	script.onerror = () => {
		sections.forEach((section) => {
			section.hidden = false;
			showMessage(section.id === 'googleSignInSection' ? 'googleLoginMessage' : 'googleSignupMessage', 'Google sign-in could not be loaded. Please try again later.');
		});
		if (optionsFallback) optionsFallback.hidden = false;
		if (optionsNote) {
			optionsNote.textContent = 'Google sign-in could not be loaded. Please try again later.';
			optionsNote.hidden = false;
		}
	};
	document.head.append(script);
}

byId('googleTwoFactorForm')?.addEventListener('submit', (event) => {
	event.preventDefault();
	if (!pendingGoogleCredential) {
		showMessage('googleLoginMessage', 'Start Google sign-in again to verify this account.');
		return;
	}
	handleGoogleCredential({ credential: pendingGoogleCredential });
});

async function savePassword(values, checkboxId) {
	if (!byId(checkboxId).checked || typeof PasswordCredential === 'undefined' || !navigator.credentials?.store) return;
	try { await navigator.credentials.store(new PasswordCredential({ id: values.username, password: values.password })); } catch {}
}

function openWorkspace(user) {
	if (mobileMode && loginView) {
		location.replace(buildWorkspaceUrl(readWorkspaceRoute(new URLSearchParams(location.search)), true));
		return;
	}
	if (!appView) {
		location.replace('/world.html');
		return;
	}
	const accountOptionsDialog = byId('accountOptionsDialog');
	if (accountOptionsDialog?.open) accountOptionsDialog.close();
	currentAccount = user;
	recoveryCodeAcknowledgementPending = false;
	setWorkspaceSecurityGate(!user.twoFactorEnabled);
	updateSeasonalTheme(user);
	if (loginView) loginView.hidden = true;
	appView.hidden = false;
	if (!loginView && byId('worldOpenLink')) byId('worldOpenLink').hidden = true;
	history.replaceState(null, '', `${location.pathname}${location.search}`);
	window.scrollTo(0, 0);
	byId('welcomeText').textContent = `Signed in as ${user.name}`;
	byId('roleBadge').textContent = roleLabel(user.role);
	byId('roleBadge').title = user.role === 'admin' ? 'Community member and community administrator' : user.role === 'staff' ? 'Community member and staff' : 'Community member';
	byId('roleDescription').textContent = user.role === 'admin' ? 'Member access plus community and account administration.' : user.role === 'staff' ? 'Staff access with full musician community participation.' : 'Member access: discover, share, listen, and connect.';
	const adminNavButton = byId('adminNavButton');
	if (adminNavButton) {
		adminNavButton.href = buildWorkspaceUrl({ view: 'admin' }, mobileMode);
		adminNavButton.hidden = user.role !== 'admin' || !user.twoFactorEnabled;
	}
	byId('adminAccountsTab').hidden = user.role !== 'admin';
	byId('community').before(byId('userDashboard'));
	byId('adminTools').hidden = user.role !== 'admin';
	byId('approvalsPanel').hidden = user.role !== 'admin';
	byId('pendingStatCard').hidden = user.role !== 'admin';
	byId('accessMetric').textContent = roleLabel(user.role);
	byId('userDashboardName').textContent = user.name;
	byId('userDashboardUsername').textContent = user.username;
	byId('userDashboardRole').textContent = roleLabel(user.role);
	if (byId('dashboardGreetingName')) byId('dashboardGreetingName').textContent = String(user.name || 'creator').trim().split(/\s+/)[0] || 'creator';
	byId('listeningRoomName').textContent = `${user.name}'s listening room`;
	byId('personalDashboardEyebrow').textContent = user.role === 'admin' ? 'Administrator workspace' : user.role === 'staff' ? 'Community staff workspace' : 'Member workspace';
	byId('personalDashboardDescription').textContent = user.role === 'admin' ? 'Manage your own member profile here. Use the Account details tab for administrator account management.' : user.role === 'staff' ? 'See your member details and take part in the global musician community.' : 'See your member details and explore opportunities, collaborations, and music from around the world.';
	byId('dashboardDate').textContent = new Intl.DateTimeFormat(undefined, { dateStyle: 'full' }).format(new Date());
	if (user.role === 'admin') {
		updateAdminPresenceClock();
		if (!window.adminPresenceTimer) window.adminPresenceTimer = window.setInterval(updateAdminPresenceClock, 1000);
	}
	if (user.country) byId('worldCountry').textContent = `Country: ${countryFlag(user.countryCode)} ${user.country}`.trim();
	const shopCurrency = marketplaceCurrencyForCurrentUser();
	if (byId('marketCurrencyLabel')) byId('marketCurrencyLabel').textContent = shopCurrency || 'not supported for online checkout';
	const listingSubmit = byId('marketplaceForm')?.querySelector('[type="submit"]');
	if (listingSubmit) listingSubmit.disabled = !shopCurrency;
	const dashboardParams = new URLSearchParams(location.search);
	const route = readWorkspaceRoute(dashboardParams);
	const requestedView = route.view;
	const paymentReturn = dashboardParams.get('marketplace') === 'payment';
	const defaultDashboard = user.role === 'admin' ? 'adminDashboard' : 'userDashboard';
	const requestedDashboard = {
		account: 'accountServices',
		admin: 'adminDashboard',
		community: 'community',
		explore: 'exploreDashboard',
		learning: 'learningDashboard',
	}[requestedView];
	selectDashboardTab(!user.twoFactorEnabled ? 'accountServices' : paymentReturn ? 'community' : requestedDashboard || defaultDashboard);
	const requestedCommunityTab = route.tab || (paymentReturn ? 'marketplace' : '');
	if (user.twoFactorEnabled && ['feed', 'gigs', 'musicians', 'bookingRequests', 'listen', 'chat', 'marketplace', 'aboutAdmin'].includes(requestedCommunityTab)) {
		selectCommunityTab(requestedCommunityTab);
		if (requestedCommunityTab === 'chat') {
			void loadChatMembership().then(() => {
				void loadChatMessages();
				void refreshChatRoomSummaries();
			});
		}
	}
	if (user.twoFactorEnabled && requestedView === 'community' && dashboardParams.get('action') === 'post') {
		window.setTimeout(() => {
			byId('communityPostBody')?.focus();
			byId('communityPostForm')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
		}, 0);
	}
	void loadAccount();
	if (user.twoFactorEnabled) {
		void loadCommunity();
		startCallInboxPolling();
		initializeWorldWidgets();
		void prepareSigningKey();
	}
	if (user.twoFactorEnabled && user.role === 'admin') {
		void loadUsers();
		void loadApprovals();
		void loadDeletedUsers();
		void loadBackups();
		void loadAdminActivity();
		if (!window.adminApprovalTimer) window.adminApprovalTimer = setInterval(() => { void loadApprovals(); }, 30_000);
		if (!window.adminActivityTimer) window.adminActivityTimer = setInterval(() => { void loadAdminActivity(); }, 60_000);
	}
	if (user.twoFactorEnabled && !window.chatRefreshTimer) window.chatRefreshTimer = setInterval(() => {
		void loadChatMessages();
		if (chatJoined && Date.now() - chatMembershipLastFetched >= 30_000) void loadChatMembership();
	}, 3_000);
}

document.addEventListener('visibilitychange', () => {
	if (document.visibilityState === 'visible' && currentAccount?.twoFactorEnabled && !recoveryCodeAcknowledgementPending) void loadChatMessages();
});

function readWorkspaceRoute(params) {
	const requestedView = params.get('view') || params.get('nextView');
	const view = ['dashboard', 'community', 'account', 'admin', 'explore', 'learning'].includes(requestedView) ? requestedView : 'dashboard';
	const requestedTab = params.get('tab') || params.get('nextTab');
	const tab = ['feed', 'gigs', 'musicians', 'bookingRequests', 'listen', 'chat', 'marketplace', 'aboutAdmin'].includes(requestedTab) ? requestedTab : '';
	return { view, tab: view === 'community' ? tab : '' };
}

function buildWorkspaceUrl(route, mobile = false) {
	const params = new URLSearchParams({ view: route.view });
	if (mobile) params.set('mobile', '1');
	if (route.tab) params.set('tab', route.tab);
	return `/world.html?${params}`;
}

function signInUrl() {
	const route = readWorkspaceRoute(new URLSearchParams(location.search));
	const params = new URLSearchParams({ nextView: route.view });
	if (route.tab) params.set('nextTab', route.tab);
	return `${mobileMode ? '/mobile' : '/'}?${params}`;
}

function updateAdminPresenceClock() {
	if (currentAccount?.role !== 'admin') return;
	const clock = byId('adminCurrentTime');
	if (!clock) return;
	const now = new Date();
	clock.dateTime = now.toISOString();
	clock.textContent = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' }).format(now);
}

function setSplashPhase(phase) {
	const splash = byId('welcomeSplash');
	if (!splash) return;
	splash.dataset.phase = phase;
	const status = byId('splashStatus');
	const progress = byId('splashProgressTrack');
	const continueButton = byId('splashContinue');
	const retryButton = byId('splashRetry');
	const menuSignInButton = byId('splashMenuSignin');
	const messages = {
		loading: 'Please wait while we prepare your music community.',
		ready: 'Thanks for waiting — your music community is ready.',
		error: 'We could not connect just now. Retry, or continue to sign in.'
	};
	if (status) status.textContent = messages[phase];
	if (progress) {
		progress.setAttribute('aria-valuetext', phase === 'ready' ? 'Your session is ready' : phase === 'error' ? 'Connection failed' : 'Preparing your secure session');
		if (phase === 'ready' || phase === 'error') progress.setAttribute('aria-valuenow', '100');
		else progress.removeAttribute('aria-valuenow');
	}
	if (continueButton) {
		continueButton.disabled = phase === 'loading';
		continueButton.setAttribute('aria-busy', String(phase === 'loading'));
		const label = continueButton.firstChild;
		if (label?.nodeType === Node.TEXT_NODE) label.textContent = phase === 'loading' ? 'Preparing your welcome ' : phase === 'error' ? 'Continue to sign in ' : 'Continue ';
		const icon = continueButton.querySelector('span');
		if (icon) icon.textContent = phase === 'loading' ? '♪' : '→';
	}
	if (retryButton) retryButton.hidden = phase !== 'error';
	if (menuSignInButton) menuSignInButton.disabled = phase === 'loading';
}

async function continueFromWelcome() {
	const splash = byId('welcomeSplash');
	if (!splash || splash.dataset.phase === 'loading') return;
	if (currentAccount) {
		setSplashPhase('loading');
		try {
			await request('logout', 'POST');
			currentAccount = null;
			signingKey = null;
			await loadState();
			setStep(initialSetupRequired ? 'setup' : 'login');
			await dismissWelcome();
			if (!initialSetupRequired) {
				showMessage('loginMessage', 'You have been signed out. Sign in or create an account to continue.', true);
				requestAnimationFrame(() => byId('username')?.focus());
			}
		} catch (error) {
			setSplashPhase('error');
			const status = byId('splashStatus');
			if (status) status.textContent = error.message;
		}
		return;
	}
	await dismissWelcome();
	if (!loginView) return;
	if (initialSetupRequired) {
		setStep('setup');
		requestAnimationFrame(() => byId('setupName')?.focus());
		return;
	}
	setStep('login');
	requestAnimationFrame(() => byId('username')?.focus());
}

function dismissWelcome() {
	const splash = byId('welcomeSplash');
	if (!splash) return Promise.resolve();
	if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
		splash.hidden = true;
		return Promise.resolve();
	}
	splash.classList.add('is-exiting');
	return new Promise((resolve) => {
		const finish = (event) => {
			if (event && (event.target !== splash || event.animationName !== 'splash-exit')) return;
			window.clearTimeout(timeout);
			splash.hidden = true;
			splash.classList.remove('is-exiting');
			resolve();
		};
		const timeout = window.setTimeout(() => finish(), 450);
		splash.addEventListener('animationend', finish, { once: true });
	});
}

function initializeWelcomeMenu() {
	const menu = byId('splashMenu');
	const toggle = byId('splashMenuToggle');
	if (!menu || !toggle) return;

	const close = () => {
		menu.classList.remove('menu-open');
		toggle.setAttribute('aria-expanded', 'false');
	};
	toggle.addEventListener('click', () => {
		const expanded = toggle.getAttribute('aria-expanded') === 'true';
		menu.classList.toggle('menu-open', !expanded);
		toggle.setAttribute('aria-expanded', String(!expanded));
	});
	menu.querySelectorAll('.splash-menu-links a').forEach((link) => link.addEventListener('click', close));
	byId('splashMenuSignin')?.addEventListener('click', () => {
		close();
		void continueFromWelcome();
	});
	document.addEventListener('keydown', (event) => {
		if (event.key !== 'Escape' || toggle.getAttribute('aria-expanded') !== 'true') return;
		close();
		toggle.focus();
	});
}

initializeWelcomeMenu();

byId('showAccountOptionsButton')?.addEventListener('click', () => {
	const dialog = byId('accountOptionsDialog');
	if (dialog && !dialog.open) dialog.showModal();
});

document.querySelectorAll('[data-enter-site]').forEach((button) => button.addEventListener('click', continueFromWelcome));
byId('splashRetry')?.addEventListener('click', () => { void loadState(); });
byId('accountEmailButton')?.addEventListener('click', () => {
	byId('accountOptionsDialog')?.close();
	setStep('login');
	requestAnimationFrame(() => byId('username')?.focus());
});
byId('accountCreateButton')?.addEventListener('click', () => {
	byId('accountOptionsDialog')?.close();
	setStep('signup');
	requestAnimationFrame(() => byId('signupEmail')?.focus());
});
byId('accountOptionsCancel')?.addEventListener('click', () => byId('accountOptionsDialog')?.close());
byId('signupContinueButton')?.addEventListener('click', () => {
	const email = byId('signupEmail');
	if (!email?.reportValidity()) return;
	revealSignupDetails();
});
byId('signupChangeEmailButton')?.addEventListener('click', () => {
	byId('signupDetailsStep').hidden = true;
	byId('signupEmailStep').hidden = false;
	showMessage('signupMessage', '');
	byId('signupEmail')?.focus();
});

function initializeSplash() {
	const splash = byId('welcomeSplash');
	const continueButton = splash?.querySelector('[data-enter-site]');
	if (!splash || !continueButton) return;
	const requestedCommunityTab = new URLSearchParams(location.search).get('tab');
	const directCommunityTab = ['feed', 'gigs', 'musicians', 'bookingRequests', 'listen', 'chat', 'marketplace', 'aboutAdmin'].includes(requestedCommunityTab);
	if (location.hash === '#signin' || new URLSearchParams(location.search).get('signup') === '1' || directCommunityTab) {
		splash.hidden = true;
		return;
	}
	setSplashPhase('loading');
}

initializeSplash();

function selectCommunityTab(name) {
	if (!currentAccount?.twoFactorEnabled || recoveryCodeAcknowledgementPending) return;
	for (const button of document.querySelectorAll('[data-community-tab]')) {
		const selected = button.dataset.communityTab === name;
		button.classList.toggle('active', selected);
		button.setAttribute('aria-selected', String(selected));
	}
	for (const panel of document.querySelectorAll('.community-tab-panel')) panel.hidden = panel.id !== `${name}Tab`;
}

function selectDashboardTab(name) {
	const panels = ['exploreDashboard', 'community', 'userDashboard', 'learningDashboard', 'accountServices', 'adminDashboard'];
	const allowed = panels.includes(name) && (name !== 'adminDashboard' || currentAccount?.role === 'admin');
	const selectedPanel = !currentAccount?.twoFactorEnabled || recoveryCodeAcknowledgementPending
		? 'accountServices'
		: allowed ? name : 'community';
	for (const button of document.querySelectorAll('[data-dashboard-tab]')) {
		const selected = button.dataset.dashboardTab === selectedPanel;
		button.classList.toggle('active', selected);
		button.setAttribute('aria-selected', String(selected));
	}
	for (const panelId of panels) {
		const panel = byId(panelId);
		if (panel) panel.hidden = panelId !== selectedPanel;
	}
}

function updateExploreMetrics() {
	const metrics = [
		['exploreTrackCount', communityData.tracks],
		['exploreMusicianCount', communityData.musicians],
		['exploreGigCount', communityData.gigs],
	];
	for (const [id, items] of metrics) {
		const element = byId(id);
		if (element) element.textContent = Array.isArray(items) ? items.length.toLocaleString() : '0';
	}
}

function initials(name) {
	return String(name || '?').trim().split(/\s+/).slice(0, 2).map((part) => part[0] || '').join('').toUpperCase();
}

function communityDate(value, options = { dateStyle: 'medium' }) {
	const raw = String(value || '');
	const normalized = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? `${raw}T12:00:00` : raw.includes('T') ? raw : `${raw.replace(' ', 'T')}Z`;
	const date = new Date(normalized);
	const language = communityData.profile?.language || 'en';
	return Number.isNaN(date.getTime()) ? '' : new Intl.DateTimeFormat(language, options).format(date);
}

function addText(parent, tag, className, text) {
	const element = document.createElement(tag);
	if (className) element.className = className;
	element.textContent = text;
	parent.append(element);
	return element;
}

function createCommunityEditor(initialText, submitLabel, onSubmit, cancelLabel = 'Cancel') {
	const form = document.createElement('form');
	form.className = 'post-inline-editor';
	const textarea = document.createElement('textarea');
	textarea.maxLength = 1200;
	textarea.required = true;
	textarea.value = initialText;
	textarea.setAttribute('aria-label', 'Message text');
	const actions = document.createElement('div');
	actions.className = 'feed-post-actions';
	const submit = document.createElement('button');
	submit.type = 'submit';
	submit.className = 'text-button';
	submit.textContent = submitLabel;
	const cancel = document.createElement('button');
	cancel.type = 'button';
	cancel.className = 'feed-action-button';
	cancel.textContent = cancelLabel;
	cancel.addEventListener('click', () => form.remove());
	const message = document.createElement('span');
	message.className = 'feed-inline-message';
	message.setAttribute('role', 'status');
	actions.append(submit, cancel, message);
	form.append(textarea, actions);
	form.addEventListener('submit', async (event) => {
		event.preventDefault();
		submit.disabled = true;
		message.textContent = '';
		try {
			await onSubmit(textarea.value.trim());
			await loadCommunity();
		} catch (error) {
			message.textContent = error.message;
			submit.disabled = false;
		}
	});
	return form;
}

function addCommunityAction(parent, label, callback, destructive = false) {
	const button = document.createElement('button');
	button.type = 'button';
	button.className = `feed-action-button${destructive ? ' destructive' : ''}`;
	button.textContent = label;
	button.addEventListener('click', callback);
	parent.append(button);
	return button;
}

function renderCommunity() {
	const feed = byId('musicFeed');
	feed.replaceChildren();
	if (!communityData.posts.length) addText(feed, 'p', 'community-empty', 'The scene is warming up. Be the first to share a musical idea or invite someone to collaborate.');
	for (const post of communityData.posts) {
		const card = document.createElement('article');
		card.className = 'feed-item';
		const person = document.createElement('div');
		person.className = 'feed-person';
		addText(person, 'span', 'avatar', initials(post.full_name));
		const identity = document.createElement('div');
		addText(identity, 'strong', '', post.full_name);
		addText(identity, 'small', '', `@${post.username} · ${communityDate(post.created_at)}`);
		person.append(identity);
		const tag = addText(person, 'span', `post-kind ${post.kind === 'collab' ? 'collab' : ''}`, post.kind === 'collab' ? 'Collaboration' : 'Musical idea');
		tag.setAttribute('aria-label', post.kind === 'collab' ? 'Looking to collaborate' : 'Musical idea');
		card.append(person);
		addText(card, 'p', 'feed-body', post.body);
		const isAuthor = Number(post.author_id) === Number(communityData.user?.id);
		const canModerate = communityData.user?.role === 'admin';
		const actions = document.createElement('div');
		actions.className = 'feed-post-actions';
		addCommunityAction(actions, 'Reply', () => {
			if (card.querySelector('.post-reply-form')) return;
			const form = createCommunityEditor('', 'Send reply', async (body) => request('community-reply', 'POST', { postId: post.id, body }));
			form.classList.add('post-reply-form');
			card.append(form);
			form.querySelector('textarea')?.focus();
		});
		if (isAuthor) addCommunityAction(actions, 'Edit', () => {
			if (card.querySelector('.post-inline-editor')) return;
			const body = card.querySelector('.feed-body');
			const form = createCommunityEditor(post.body, 'Save post', async (nextBody) => request('community-post-edit', 'POST', { id: post.id, body: nextBody }));
			body.replaceWith(form);
		});
		if (isAuthor || canModerate) addCommunityAction(actions, 'Delete', async (event) => {
			if (!window.confirm('Delete this post and its replies?')) return;
			try { await request('community-post-delete', 'POST', { id: post.id }); await loadCommunity(); }
			catch (error) { window.alert(error.message); }
		}, true);
		card.append(actions);
		const replies = (communityData.replies || []).filter((reply) => Number(reply.post_id) === Number(post.id));
		if (replies.length) {
			const replyList = document.createElement('div');
			replyList.className = 'post-replies';
			for (const reply of replies) {
				const replyCard = document.createElement('article');
				replyCard.className = 'post-reply';
				const replyHeader = document.createElement('div');
				replyHeader.className = 'post-reply-header';
				addText(replyHeader, 'strong', '', reply.full_name);
				addText(replyHeader, 'small', '', `@${reply.username} · ${communityDate(reply.created_at)}`);
				addText(replyCard, 'p', 'feed-body', reply.body);
				replyCard.prepend(replyHeader);
				const replyAuthor = Number(reply.author_id) === Number(communityData.user?.id);
				if (replyAuthor || canModerate) {
					const replyActions = document.createElement('div');
					replyActions.className = 'feed-post-actions';
					if (replyAuthor) addCommunityAction(replyActions, 'Edit', () => {
						if (replyCard.querySelector('.post-inline-editor')) return;
						const body = replyCard.querySelector('.feed-body');
						const form = createCommunityEditor(reply.body, 'Save reply', async (nextBody) => request('community-reply-edit', 'POST', { id: reply.id, body: nextBody }));
						body.replaceWith(form);
					});
					addCommunityAction(replyActions, 'Delete', async () => {
						if (!window.confirm('Delete this reply?')) return;
						try { await request('community-reply-delete', 'POST', { id: reply.id }); await loadCommunity(); }
						catch (error) { window.alert(error.message); }
					}, true);
					replyCard.append(replyActions);
				}
				replyList.append(replyCard);
			}
			card.append(replyList);
		}
		feed.append(card);
	}

	const gigList = byId('gigList');
	gigList.replaceChildren();
	byId('gigCount').textContent = `${communityData.gigs.length} ${communityData.gigs.length === 1 ? 'gig' : 'gigs'}`;
	byId('featuredGigCount').textContent = `${communityData.gigs.length} upcoming ${communityData.gigs.length === 1 ? 'opportunity' : 'opportunities'}`;
	if (!communityData.gigs.length) addText(gigList, 'p', 'community-empty', 'No upcoming gigs yet. Know a stage that needs a sound? Post the first opportunity.');
	for (const gig of communityData.gigs) {
		const card = document.createElement('article');
		card.className = 'gig-item';
		const dateBadge = document.createElement('div');
		dateBadge.className = 'gig-date';
		const date = new Date(`${gig.event_date}T12:00:00`);
		addText(dateBadge, 'span', '', Number.isNaN(date.getTime()) ? 'TBA' : new Intl.DateTimeFormat(undefined, { month: 'short' }).format(date));
		addText(dateBadge, 'strong', '', Number.isNaN(date.getTime()) ? '—' : new Intl.DateTimeFormat(undefined, { day: '2-digit' }).format(date));
		const details = document.createElement('div');
		details.className = 'gig-details';
		addText(details, 'h4', '', gig.title);
		addText(details, 'p', 'gig-meta', `${gig.location} · ${communityDate(gig.event_date, { dateStyle: 'long' })}`);
		addText(details, 'p', 'gig-description', gig.description);
		addText(details, 'span', 'gig-kind', ({ gig: 'Live show', audition: 'Audition', collaboration: 'Collaboration', session: 'Session work', festival: 'Festival', lesson: 'Lesson' })[gig.opportunity_type] || 'Opportunity');
		if (gig.compensation) addText(details, 'p', 'gig-compensation', gig.compensation);
		addText(details, 'small', 'gig-poster', `Posted by ${gig.full_name}`);
		const action = gig.contact_email ? document.createElement('a') : null;
		if (action) { action.className = 'text-button gig-contact'; action.href = `mailto:${encodeURIComponent(gig.contact_email)}?subject=${encodeURIComponent(`Musicians World: ${gig.title}`)}`; action.textContent = 'Get in touch'; }
		card.append(dateBadge, details);
		if (action) card.append(action);
		gigList.append(card);
	}

	const countries = renderMusicianDirectory();
	renderBookingRequests();
	renderTracks();
	renderMarketplaceListings();
	void loadChatMessages();

	const countryOptions = byId('countryOptions');
	if (countryOptions) countryOptions.replaceChildren(...countries.map((country) => new Option(country, country)));
	for (const [field, key] of [['profileLocation', 'location'], ['profileCountry', 'country'], ['profileInstruments', 'instruments'], ['profileGenres', 'genres'], ['profileBio', 'bio'], ['profileContactEmail', 'contact_email']]) {
		const input = byId(field);
		if (input && document.activeElement !== input) input.value = communityData.profile?.[key] || (field === 'profileCountry' ? detectedCountry : '');
	}
	const memberType = byId('profileMemberType');
	if (memberType && document.activeElement !== memberType) memberType.value = communityData.profile?.member_type || 'viewer';
	const language = byId('profileLanguage');
	if (language && document.activeElement !== language) language.value = communityData.profile?.language || 'en';
	const preset = communityData.profile?.avatar_preset || 'guitar';
	const presetSelect = byId('profileAvatarPreset');
	if (presetSelect && document.activeElement !== presetSelect) presetSelect.value = preset;
	const shareLocation = byId('profileShareLocation');
	if (shareLocation && document.activeElement !== shareLocation) shareLocation.checked = Boolean(communityData.profile?.share_location);
	byId('profileLatitude').value = communityData.profile?.latitude ?? '';
	byId('profileLongitude').value = communityData.profile?.longitude ?? '';
	renderProfileAvatar();
	renderAdminProfile();
	renderAdminPublicProfile();
}

function renderMusicianDirectory() {
	const grid = byId('musicianGrid');
	grid.replaceChildren();
	const countryFilter = byId('musicianCountryFilter');
	const bookingRecipient = byId('bookingRecipient');
	const selectedCountry = countryFilter?.value || '';
	const countries = [...new Set([...communityData.musicians.map((musician) => musician.country), detectedCountry].filter(Boolean))].sort((a, b) => a.localeCompare(b));
	if (countryFilter) {
		countryFilter.replaceChildren(new Option('All countries', ''), ...countries.map((country) => new Option(country, country)));
		countryFilter.value = countries.includes(selectedCountry) ? selectedCountry : '';
	}
	if (bookingRecipient) {
		const eligibleMusicians = communityData.musicians.filter((musician) => musician.id !== communityData.user?.id && ['singer', 'instrumentalist'].includes(musician.member_type));
		bookingRecipient.replaceChildren(new Option('Choose a musician', ''), ...eligibleMusicians.map((musician) => new Option(`${musician.full_name} (@${musician.username})`, String(musician.id))));
	}
	const visibleMusicians = communityData.musicians.filter((musician) => !selectedCountry || String(musician.country || '').toLocaleLowerCase() === selectedCountry.toLocaleLowerCase());
	byId('musicianCount').textContent = `${visibleMusicians.length} ${visibleMusicians.length === 1 ? 'musician' : 'musicians'}${selectedCountry ? ` in ${selectedCountry}` : ''}`;
	byId('featuredMusicianCount').textContent = `${communityData.musicians.length} musicians in the community`;
	if (!visibleMusicians.length) addText(grid, 'p', 'community-empty', selectedCountry ? `No musicians have shared a profile from ${selectedCountry} yet.` : 'The community directory is ready for its first musicians.');
	for (const musician of visibleMusicians) {
		const card = document.createElement('article');
		card.className = 'musician-card';
		const top = document.createElement('div');
		top.className = 'musician-top';
		const avatar = document.createElement('span');
		avatar.className = 'avatar musician-avatar';
		if (musician.has_avatar) {
			const image = document.createElement('img');
			image.src = `/api?action=member-avatar&id=${encodeURIComponent(musician.id)}`;
			image.alt = `${musician.full_name}'s profile picture`;
			avatar.append(image);
		} else avatar.textContent = avatarIcon(musician.avatar_preset);
		top.append(avatar);
		const name = document.createElement('div');
		addText(name, 'h4', '', musician.full_name);
		addText(name, 'p', 'musician-handle', `@${musician.username}`);
		top.append(name);
		card.append(top);
		addText(card, 'p', 'musician-focus', musician.instruments || memberTypeLabel(musician.member_type));
		const place = [musician.location, musician.country].filter(Boolean).join(', ');
		if (place) addText(card, 'p', 'musician-location', `⌖ ${place}`);
		if (musician.share_location && Number.isFinite(Number(musician.latitude)) && Number.isFinite(Number(musician.longitude))) {
			const coordinates = `${Number(musician.latitude).toFixed(5)}, ${Number(musician.longitude).toFixed(5)}`;
			const map = document.createElement('a');
			map.className = 'musician-location';
			map.href = `https://maps.google.com/?q=${encodeURIComponent(`${musician.latitude},${musician.longitude}`)}`;
			map.target = '_blank';
			map.rel = 'noopener noreferrer';
			map.textContent = `⌖ Shared exact location · ${coordinates}`;
			card.append(map);
		}
		if (musician.genres) addText(card, 'p', 'genre-tags', musician.genres);
		if (musician.bio) addText(card, 'p', 'musician-bio', musician.bio);
		if (musician.contact_email && musician.id !== communityData.user.id) {
			const contact = document.createElement('a');
			contact.className = 'text-button';
			contact.href = `mailto:${encodeURIComponent(musician.contact_email)}?subject=${encodeURIComponent('Hello from Musicians World')}`;
			contact.textContent = 'Contact musician';
			card.append(contact);
		} else if (musician.id === communityData.user.id) addText(card, 'span', 'you-label', 'Your profile');
		else addText(card, 'span', 'private-contact', 'Contact details not shared');
		if (musician.id !== communityData.user.id && ['singer', 'instrumentalist'].includes(musician.member_type)) {
			const requestBooking = document.createElement('button');
			requestBooking.type = 'button';
			requestBooking.className = 'text-button musician-booking-button';
			requestBooking.dataset.bookingRecipient = String(musician.id);
			requestBooking.textContent = 'Ask about a booking';
			card.append(requestBooking);
		}
		grid.append(card);
	}
	return countries;
}

function renderBookingRequests() {
	const requests = communityData.bookingRequests || [];
	const currentUserId = Number(communityData.user?.id);
	const received = byId('bookingReceivedList');
	const sent = byId('bookingSentList');
	received.replaceChildren();
	sent.replaceChildren();
	const eventLabels = {
		'live-performance': 'Live performance',
		wedding: 'Wedding',
		worship: 'Worship service',
		'studio-session': 'Studio session',
		other: 'Other event',
	};
	const statusLabels = { pending: 'Awaiting a response', interested: 'Interested · discuss details directly', declined: 'Declined', withdrawn: 'Withdrawn' };
	const renderRequest = (request, incoming) => {
		const card = document.createElement('article');
		card.className = 'booking-request-card';
		const heading = document.createElement('div');
		heading.className = 'booking-request-heading';
		addText(heading, 'h4', '', incoming ? request.requester_name : request.recipient_name);
		addText(heading, 'span', `booking-status booking-status-${request.status}`, statusLabels[request.status] || 'Inquiry update');
		card.append(heading);
		addText(card, 'p', 'booking-request-meta', `${eventLabels[request.event_type] || 'Music event'} · ${request.location}${request.event_date ? ` · ${communityDate(request.event_date, { dateStyle: 'long' })}` : ''}`);
		addText(card, 'p', 'booking-request-message', request.message);
		if (request.status === 'interested') addText(card, 'p', 'booking-request-note', 'This response does not confirm a booking, reserve a date, or agree to payment.');
		const actions = document.createElement('div');
		actions.className = 'booking-request-actions';
		const addAction = (label, response, primary = false) => {
			const button = document.createElement('button');
			button.type = 'button';
			button.className = primary ? 'primary' : 'text-button';
			button.textContent = label;
			button.addEventListener('click', async () => {
				button.disabled = true;
				try {
					const result = await request('booking-request-response', 'POST', { id: request.id, response });
					showMessage('bookingRequestMessage', result.message, true);
					await loadCommunity();
				} catch (error) {
					showMessage('bookingRequestMessage', error.message);
					button.disabled = false;
				}
			});
			actions.append(button);
		};
		if (incoming && request.status === 'pending') {
			addAction('Interested', 'interested', true);
			addAction('Decline', 'declined');
		} else if (!incoming && request.status === 'pending') addAction('Withdraw inquiry', 'withdrawn');
		if (actions.childElementCount) card.append(actions);
		return card;
	};
	for (const inquiry of requests) {
		const incoming = Number(inquiry.recipient_id) === currentUserId;
		(incoming ? received : sent).append(renderRequest(inquiry, incoming));
	}
	if (!received.childElementCount) addText(received, 'p', 'community-empty', 'No booking inquiries have been sent to you yet.');
	if (!sent.childElementCount) addText(sent, 'p', 'community-empty', 'You have not sent a booking inquiry yet.');
}

async function loadCommunity() {
	try {
		communityData = await request('community', 'GET');
		updateExploreMetrics();
		updateMemberDashboard(communityData.user || currentAccount, communityData.profile);
		if (communityData.profile?.language) {
			if (languageChosenBeforeSignIn && currentAccount) {
				const language = localStorage.getItem('mw-language') || communityData.profile.language;
				languageChosenBeforeSignIn = false;
				setPreferredLanguage(language);
				try {
					const result = await request('update-language', 'POST', { language });
					communityData.profile.language = result.language;
				} catch (error) {
					showMessage('accountMessage', error.message);
				}
			} else setPreferredLanguage(communityData.profile.language);
		}
		renderCommunity();
		if (byId('marketplaceOrders')) void loadMarketplaceOrders();
		const params = new URLSearchParams(location.search);
		const reference = params.get('reference');
		if (params.get('marketplace') === 'payment' && reference && paymentVerificationStarted !== reference) {
			paymentVerificationStarted = reference;
			void verifyMarketplacePayment(reference).then(() => {
				const cleanParams = new URLSearchParams(location.search);
				cleanParams.delete('marketplace');
				cleanParams.delete('reference');
				const remainingQuery = cleanParams.toString();
				history.replaceState(null, '', `${location.pathname}${remainingQuery ? `?${remainingQuery}` : ''}${location.hash}`);
			}).catch((error) => {
				paymentVerificationStarted = '';
				showMessage('marketplaceMessage', error.message);
			});
		}
	} catch (error) {
		for (const id of ['musicFeed', 'gigList', 'musicianGrid']) {
			const container = byId(id);
			container.replaceChildren();
			addText(container, 'p', 'community-empty', error.message);
		}
		byId('featuredGigCount').textContent = 'Unavailable';
		byId('featuredMusicianCount').textContent = 'Unavailable';
		for (const id of ['exploreTrackCount', 'exploreMusicianCount', 'exploreGigCount']) {
			const element = byId(id);
			if (element) element.textContent = 'Unavailable';
		}
	}
}

function renderTracks() {
	const feed = byId('trackFeed');
	feed.replaceChildren();
	if (!communityData.tracks?.length) {
		addText(feed, 'p', 'community-empty', 'No tracks shared yet. Add the first sound to the listening room.');
		return;
	}
	const commentsByTrack = new Map();
	for (const comment of communityData.comments || []) {
		if (!commentsByTrack.has(Number(comment.track_id))) commentsByTrack.set(Number(comment.track_id), []);
		commentsByTrack.get(Number(comment.track_id)).push(comment);
	}
	for (const track of communityData.tracks) {
		const card = document.createElement('article');
		card.className = 'track-card';
		const heading = document.createElement('div');
		heading.className = 'track-heading';
		const avatar = addText(heading, 'span', 'avatar', initials(track.full_name));
		avatar.setAttribute('aria-hidden', 'true');
		const titleGroup = document.createElement('div');
		addText(titleGroup, 'h4', '', track.title);
		addText(titleGroup, 'small', '', `${track.full_name} · ${communityDate(track.created_at)}`);
		heading.append(titleGroup);
		card.append(heading);
		if (track.genre) addText(card, 'span', 'track-genre', track.genre);
		if (track.note) addText(card, 'p', 'track-note', track.note);
		const source = track.has_upload ? null : new URL(track.audio_url);
		const isVideo = track.media_type === 'video';
		const audioFile = !isVideo && (Boolean(track.has_upload) || /\.(mp3|m4a|ogg|oga|wav|webm|aac|flac)$/i.test(source.pathname));
		let player;
		if (isVideo) {
			player = document.createElement('iframe');
			player.className = 'stream-embed video-embed';
			player.loading = 'lazy';
			player.title = `${currentAccount?.name || 'Your'}'s listening room: ${track.title} by ${track.full_name}`;
			player.referrerPolicy = 'strict-origin-when-cross-origin';
			player.allow = 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share';
			player.allowFullscreen = true;
			if (source.hostname === 'youtu.be') {
				player.src = `https://www.youtube-nocookie.com/embed/${source.pathname.slice(1).split('/')[0]}`;
			} else if (['youtube.com', 'www.youtube.com', 'music.youtube.com'].includes(source.hostname)) {
				const videoId = source.searchParams.get('v') || source.pathname.match(/^\/(?:embed|shorts)\/([A-Za-z0-9_-]{11})/)[1];
				player.src = `https://www.youtube-nocookie.com/embed/${videoId}`;
			} else {
				const videoId = source.pathname.split('/').filter(Boolean).at(-1);
				player.src = `https://player.vimeo.com/video/${videoId}`;
			}
		} else if (audioFile) {
			player = document.createElement('audio');
			player.controls = true;
			player.preload = 'none';
			player.src = track.has_upload ? `/api?action=community-audio&id=${encodeURIComponent(track.id)}` : source.href;
			player.setAttribute('aria-label', `${currentAccount?.name || 'Your'}'s listening room: ${track.title} by ${track.full_name}`);
		} else {
			player = document.createElement('iframe');
			player.className = 'stream-embed';
			player.loading = 'lazy';
			player.title = `Listen to ${track.title} by ${track.full_name}`;
			player.referrerPolicy = 'strict-origin-when-cross-origin';
			player.allow = 'autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture';
			player.allowFullscreen = true;
			if (source.hostname === 'open.spotify.com') {
				const [, kind, id] = source.pathname.match(/^\/(?:intl-[a-z]{2}\/)?(track|episode|album|playlist)\/([A-Za-z0-9]+)/i);
				player.src = `https://open.spotify.com/embed/${kind}/${id}?utm_source=generator`;
			} else if (source.hostname.endsWith('youtube.com') || source.hostname === 'youtu.be') {
				player.classList.add('youtube-embed');
				const videoId = source.hostname === 'youtu.be' ? source.pathname.slice(1).split('/')[0] : (source.searchParams.get('v') || source.pathname.match(/^\/(?:embed|shorts)\/([A-Za-z0-9_-]{11})/)[1]);
				player.src = `https://www.youtube-nocookie.com/embed/${videoId}?rel=0`;
			} else {
				player.src = `https://w.soundcloud.com/player/?url=${encodeURIComponent(source.href)}&color=%23176b52&auto_play=false&hide_related=true&show_comments=false&show_user=true&show_reposts=false&visual=true`;
			}
		}
		const fallback = document.createElement('a');
		fallback.className = 'track-fallback';
		fallback.href = track.has_upload ? `/api?action=community-audio&id=${encodeURIComponent(track.id)}` : track.audio_url;
		fallback.target = '_blank';
		fallback.rel = 'noopener noreferrer';
		fallback.textContent = isVideo ? 'Open video source' : 'Open audio source';
		fallback.hidden = true;
		player.addEventListener('error', () => { fallback.hidden = false; });
		card.append(player);
		addText(card, 'small', 'track-personal-label', `${currentAccount?.name || 'Your'}'s listening room`);
		card.append(fallback);
		const actions = document.createElement('div');
		actions.className = 'track-actions';
		const like = document.createElement('button');
		like.className = `like-button${track.liked ? ' liked' : ''}`;
		like.type = 'button';
		like.setAttribute('aria-pressed', String(Boolean(track.liked)));
		like.textContent = `${track.liked ? '♥' : '♡'} Listen love · ${Number(track.like_count || 0)}`;
		like.addEventListener('click', async () => {
			like.disabled = true;
			try { await request('community-like', 'POST', { trackId: track.id }); await loadCommunity(); }
			catch (error) { like.title = error.message; }
			finally { like.disabled = false; }
		});
		actions.append(like);
		addText(actions, 'span', 'comment-count', `${(commentsByTrack.get(Number(track.id)) || []).length} recent comments`);
		card.append(actions);
		const comments = document.createElement('div');
		comments.className = 'track-comments';
		for (const comment of (commentsByTrack.get(Number(track.id)) || []).slice(0, 3).reverse()) {
			const item = document.createElement('p');
			addText(item, 'strong', '', comment.full_name);
			item.append(document.createTextNode(` ${comment.body}`));
			comments.append(item);
		}
		const form = document.createElement('form');
		form.className = 'track-comment-form';
		const input = document.createElement('input');
		input.name = 'body'; input.maxLength = 500; input.placeholder = 'Leave a kind note or musical thought…'; input.setAttribute('aria-label', `Comment on ${track.title}`); input.required = true;
		const submit = document.createElement('button');
		submit.type = 'submit'; submit.textContent = 'Comment';
		form.append(input, submit);
		form.addEventListener('submit', async (event) => {
			event.preventDefault(); submit.disabled = true;
			try { await request('community-comment', 'POST', { trackId: track.id, body: input.value.trim() }); await loadCommunity(); }
			catch (error) { input.setCustomValidity(error.message); input.reportValidity(); input.addEventListener('input', () => input.setCustomValidity(''), { once: true }); }
			finally { submit.disabled = false; }
		});
		comments.append(form);
		card.append(comments);
		feed.append(card);
	}
}

function renderProfileAvatar() {
	const preview = byId('profileAvatarPreview');
	if (!preview) return;
	preview.replaceChildren();
	if (communityData.profile?.has_avatar) {
		const image = document.createElement('img');
		image.src = `/api?action=member-avatar&id=${encodeURIComponent(communityData.user.id)}`;
		image.alt = 'Your profile picture';
		preview.append(image);
	} else preview.textContent = avatarIcon(byId('profileAvatarPreset')?.value || communityData.profile?.avatar_preset);
}

function renderAdminProfile() {
	if (communityData.user?.role !== 'admin') return;
	const profile = communityData.profile || {};
	const publicName = byId('adminPublicDisplayName');
	if (publicName && document.activeElement !== publicName) publicName.value = String(profile.public_name || '').trim() || DEFAULT_ADMIN_PUBLIC_NAME;
	const bio = byId('adminProfileBio');
	if (bio && document.activeElement !== bio) bio.value = profile.bio || DEFAULT_ADMIN_PUBLIC_BIO;
	const preview = byId('adminProfilePreview');
	if (preview) {
		preview.replaceChildren();
		if (profile.has_avatar && communityData.user.id) {
			const image = document.createElement('img');
			image.src = `/api?action=member-avatar&id=${encodeURIComponent(communityData.user.id)}`;
			image.alt = 'Admin profile picture';
			preview.append(image);
		} else preview.textContent = 'MW';
	}
	const removeLabel = byId('adminProfileRemoveLabel');
	if (removeLabel) removeLabel.hidden = !profile.has_avatar;
}

function renderAdminPublicProfile() {
	const profile = communityData.adminProfile;
	const card = byId('adminPublicProfileCard');
	const empty = byId('adminPublicProfileEmpty');
	if (!card || !empty) return;
	card.hidden = !profile;
	empty.hidden = Boolean(profile);
	if (!profile) return;

	const name = profile.name || 'Musicians World admin';
	byId('adminPublicName').textContent = name;
	byId('adminPublicBio').textContent = profile.bio || DEFAULT_ADMIN_PUBLIC_BIO;
	const avatar = byId('adminPublicAvatar');
	avatar.replaceChildren();
	avatar.textContent = initials(name) || 'MW';
	if (profile.hasAvatar && profile.id) {
		const image = document.createElement('img');
		image.src = `/api?action=member-avatar&id=${encodeURIComponent(profile.id)}`;
		image.alt = `${name}'s profile picture`;
		avatar.replaceChildren(image);
	}
}

const communityChatRooms = {
	general: { title: 'General chat', description: 'Talk with everyone in the community', icon: '🌍', prompts: ['Say hello to the community', 'What are you listening to today?'] },
	singers: { title: 'Singers and vocalists', description: 'Share your voice and ideas', icon: '🎤', prompts: ['Introduce yourself', 'What are you working on?'] },
	instrumentalists: { title: 'Instrumentalists', description: 'Find players and collaborators', icon: '🎸', prompts: ['Introduce yourself and your instrument', 'Who would you like to collaborate with?'] },
	marketplace: { title: 'Instrument and gear', description: 'Discuss instruments, equipment, and listings', icon: '🎹', prompts: ['What gear are you looking for?', 'Share a tip about your setup'] },
	support: { title: 'Community support', description: 'Ask general platform questions; do not share private details', icon: '♪', prompts: ['How do I use this feature?', 'Who can help with a platform issue?'] },
};

function chatRoomStorageKey(room) {
	const userId = Number(communityData.user?.id || currentAccount?.id);
	return `mw-chat-read:${userId}:${room}`;
}

function isChatRoomOpen() {
	return Boolean(appView && !appView.hidden && byId('chatTab') && !byId('chatTab').hidden);
}

function selectChatRoom(room) {
	const selectedRoom = communityChatRooms[room];
	if (!selectedRoom) return;
	activeDirectChatId = null;
	const voiceButton = byId('voiceRecordButton');
	if (voiceButton) voiceButton.hidden = false;
	const select = byId('chatRoomSelect');
	if (select) select.value = room;
	for (const button of document.querySelectorAll('[data-chat-room]')) {
		const selected = button.dataset.chatRoom === room;
		button.classList.toggle('active', selected);
		button.setAttribute('aria-pressed', String(selected));
		const roomDetails = communityChatRooms[button.dataset.chatRoom];
		const summary = button.querySelector('.chat-room-copy small');
		if (summary && roomDetails) summary.textContent = window.MWLocale?.translate(roomDetails.description) || roomDetails.description;
	}
	for (const button of document.querySelectorAll('[data-direct-chat-id]')) {
		button.classList.remove('active');
		button.setAttribute('aria-pressed', 'false');
	}
	const title = byId('chatRoomTitle');
	if (title) title.textContent = window.MWLocale?.translate(selectedRoom.title) || selectedRoom.title;
	const avatar = byId('chatRoomAvatar');
	if (avatar) avatar.textContent = selectedRoom.icon;
	const description = byId('chatRoomDescription');
	if (description) description.textContent = window.MWLocale?.translate(selectedRoom.description) || selectedRoom.description;
	const suggestions = byId('chatRoomSuggestions');
	if (suggestions) {
		suggestions.replaceChildren();
		for (const prompt of selectedRoom.prompts) {
			const suggestion = document.createElement('button');
			suggestion.type = 'button';
			suggestion.className = 'chat-room-suggestion';
			suggestion.textContent = window.MWLocale?.translate(prompt) || prompt;
			suggestion.addEventListener('click', () => {
				const message = byId('chatMessageBody');
				if (message) {
					message.value = suggestion.textContent;
					message.focus();
				}
			});
			suggestions.append(suggestion);
		}
	}
}

function renderChatContacts() {
	const list = byId('chatContacts');
	const count = byId('chatMemberCount');
	if (!list) return;
	const contacts = chatMembers.filter((member) => Number(member.id) !== Number(communityData.user?.id || currentAccount?.id));
	if (count) count.textContent = contacts.length.toLocaleString();
	list.replaceChildren();
	if (!contacts.length) {
		addText(list, 'p', 'community-empty', 'You are the first member here. Invite others to join chat.');
		return;
	}
	for (const member of contacts) {
		const button = document.createElement('button');
		button.type = 'button';
		button.className = 'chat-contact-button';
		button.dataset.directChatId = String(member.id);
		button.setAttribute('aria-pressed', String(Number(member.id) === activeDirectChatId));
		if (Number(member.id) === activeDirectChatId) button.classList.add('active');
		const avatar = addText(button, 'span', 'chat-contact-avatar', String(member.name || '?').trim().split(/\s+/).slice(0, 2).map((part) => part[0] || '').join('').toUpperCase() || '?');
		avatar.setAttribute('aria-hidden', 'true');
		const copy = document.createElement('span');
		copy.className = 'chat-contact-copy';
		addText(copy, 'strong', '', member.name);
		addText(copy, 'small', '', memberTypeLabel(member.memberType));
		button.append(copy);
		button.addEventListener('click', () => selectDirectChat(member));
		list.append(button);
	}
}

function selectDirectChat(member) {
	activeDirectChatId = Number(member.id);
	const voiceButton = byId('voiceRecordButton');
	if (voiceButton) voiceButton.hidden = true;
	for (const button of document.querySelectorAll('[data-chat-room]')) {
		button.classList.remove('active');
		button.setAttribute('aria-pressed', 'false');
	}
	for (const button of document.querySelectorAll('[data-direct-chat-id]')) {
		const selected = Number(button.dataset.directChatId) === activeDirectChatId;
		button.classList.toggle('active', selected);
		button.setAttribute('aria-pressed', String(selected));
	}
	if (byId('chatRoomTitle')) byId('chatRoomTitle').textContent = member.name;
	if (byId('chatRoomAvatar')) byId('chatRoomAvatar').textContent = String(member.name || '?').trim().split(/\s+/).slice(0, 2).map((part) => part[0] || '').join('').toUpperCase() || '?';
	if (byId('chatRoomDescription')) byId('chatRoomDescription').textContent = 'Private conversation';
	byId('chatRoomSuggestions')?.replaceChildren();
	if (byId('chatCallPanel')) byId('chatCallPanel').hidden = true;
	void loadChatMessages();
}

async function loadChatMembership() {
	const panel = byId('chatMembershipPanel');
	const card = byId('chatCard');
	if (!panel || !card) return;
	const previousDirectChatId = activeDirectChatId;
	const joinButton = byId('joinCommunityChatButton');
	const retryButton = byId('retryChatMembershipButton');
	if (joinButton) joinButton.disabled = true;
	if (retryButton) retryButton.hidden = true;
	try {
		const state = await request('community-chat-membership', 'GET');
		chatMembershipLastFetched = Date.now();
		chatMembershipLoaded = true;
		chatJoined = Boolean(state.joined);
		chatMembers = chatJoined ? state.members || [] : [];
		if (!chatJoined) {
			activeDirectChatId = null;
			panel.hidden = false;
			card.hidden = true;
			showMessage('chatMembershipStatus', 'Community chat is optional. Join to read and send messages.');
			if (joinButton) {
				joinButton.hidden = false;
				joinButton.disabled = false;
			}
			renderChatContacts();
			return;
		}
		panel.hidden = true;
		card.hidden = false;
		if (joinButton) joinButton.hidden = true;
		renderChatContacts();
		const previousDirectMember = chatMembers.find((member) => Number(member.id) === previousDirectChatId);
		if (previousDirectMember) selectDirectChat(previousDirectMember);
		else selectChatRoom(communityChatRooms[byId('chatRoomSelect')?.value] ? byId('chatRoomSelect').value : 'general');
	} catch (error) {
		chatMembershipLastFetched = 0;
		chatMembershipLoaded = false;
		chatJoined = false;
		chatMembers = [];
		panel.hidden = false;
		card.hidden = true;
		showMessage('chatMembershipStatus', error.message);
		if (joinButton) {
			joinButton.hidden = true;
			joinButton.disabled = true;
		}
		if (retryButton) retryButton.hidden = false;
	}
}

byId('joinCommunityChatButton')?.addEventListener('click', async (event) => {
	const button = event.currentTarget;
	button.disabled = true;
	try {
		const result = await request('community-chat-membership', 'POST', { operation: 'join' });
		showMessage('chatMembershipStatus', result.message, true);
		await loadChatMembership();
		if (chatJoined) {
			selectChatRoom('general');
			await loadChatMessages();
			void refreshChatRoomSummaries();
		}
	} catch (error) {
		showMessage('chatMembershipStatus', error.message);
		button.disabled = false;
	}
});

byId('retryChatMembershipButton')?.addEventListener('click', () => { void loadChatMembership(); });
byId('leaveCommunityChatButton')?.addEventListener('click', async (event) => {
	if (!confirm('Leave community chat? You can join again later; your saved messages will remain stored.')) return;
	const button = event.currentTarget;
	button.disabled = true;
	try {
		const result = await request('community-chat-membership', 'POST', { operation: 'leave' });
		showMessage('chatMembershipStatus', result.message, true);
		await loadChatMembership();
	} catch (error) {
		showMessage('chatRoomStatus', error.message);
	} finally {
		button.disabled = false;
	}
});

async function refreshChatRoomSummaries(markReadRoom = '') {
	if (!currentAccount || !chatJoined || !byId('chatMessages')) return;
	if (Date.now() - chatSummaryLastFetched < 10_000) return;
	chatSummaryLastFetched = Date.now();
	try {
		const { rooms } = await request('community-room-summaries', 'GET');
		const activeRoom = byId('chatRoomSelect')?.value;
		for (const room of rooms) {
			const count = Math.max(0, Number(room.message_count) || 0);
			const key = chatRoomStorageKey(room.room);
			const storedValue = localStorage.getItem(key);
			const stored = storedValue === null ? count : Number(storedValue);
			const lastRead = storedValue === null || !Number.isSafeInteger(stored) || stored < 0
				? count
				: markReadRoom === room.room || isChatRoomOpen() && activeRoom === room.room
					? count
					: Math.min(stored, count);
			localStorage.setItem(key, String(lastRead));
			const unread = Math.max(0, count - lastRead);
			const badge = document.querySelector(`[data-chat-unread="${room.room}"]`);
			const button = document.querySelector(`[data-chat-room="${room.room}"]`);
			if (badge) {
				badge.hidden = unread === 0;
				badge.textContent = unread > 99 ? '99+' : String(unread);
				badge.setAttribute('aria-label', `${unread} unread messages`);
			}
			if (button) {
				button.classList.toggle('has-unread', unread > 0);
				if (unread) button.title = `${unread} unread messages`;
				else button.removeAttribute('title');
			}
		}
		const status = byId('chatRoomStatus');
		if (status) status.textContent = '';
	} catch (error) {
		chatSummaryLastFetched = 0;
		showMessage('chatRoomStatus', error.message);
	}
}

document.querySelectorAll('[data-chat-room]').forEach((button) => {
	button.addEventListener('click', () => {
		selectChatRoom(button.dataset.chatRoom);
		void loadChatMessages();
	});
});

async function loadChatMessages() {
	const room = byId('chatRoomSelect')?.value;
	const list = byId('chatMessages');
	if (!room || !list || !chatMembershipLoaded || !chatJoined || appView?.hidden || !isChatRoomOpen()) return;
	const directChatId = activeDirectChatId;
	const directMember = directChatId === null ? null : chatMembers.find((member) => Number(member.id) === directChatId);
	if (directChatId !== null && !directMember) return;
	if (directChatId === null) selectChatRoom(room);
	const requestToken = ++chatMessageLoadToken;
	const wasAtBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 100;
	try {
		const { messages } = directChatId === null
			? await request('community-messages', 'GET', { room })
			: await request('direct-messages', 'GET', { with: directChatId });
		if (requestToken !== chatMessageLoadToken || !chatJoined || !isChatRoomOpen() || byId('chatRoomSelect')?.value !== room || activeDirectChatId !== directChatId) return;
		const chatKey = directChatId === null ? `room:${room}` : `direct:${directChatId}`;
		const signature = messages.map((message) => message.id).join(',');
		if (chatKey === renderedChatKey && signature === renderedChatSignature) {
			if (directChatId === null) void refreshChatRoomSummaries(room);
			return;
		}
		renderedChatKey = chatKey;
		renderedChatSignature = signature;
		list.replaceChildren();
		if (!messages.length) {
			const roomTitle = directMember?.name || (window.MWLocale?.translate(communityChatRooms[room].title) || communityChatRooms[room].title);
			addText(list, 'p', 'community-empty', `Start the ${roomTitle} conversation. Share an idea or say hello.`);
			if (directChatId === null) void refreshChatRoomSummaries(room);
			return;
		}
		for (const message of messages) {
			const item = document.createElement('article');
			item.className = `chat-message${Number(message.author_id) === Number(communityData.user?.id) ? ' own-message' : ''}`;
			const initials = String(message.full_name || '?').trim().split(/\s+/).slice(0, 2).map((part) => part[0]).join('').toUpperCase();
			addText(item, 'span', 'chat-message-avatar', initials || '?');
			const bubble = document.createElement('div');
			bubble.className = 'chat-message-bubble';
			const meta = document.createElement('header');
			meta.className = 'chat-message-meta';
			const identity = addText(meta, 'strong', '', message.full_name);
			identity.title = `@${message.username}`;
			const timestamp = addText(meta, 'time', '', communityDate(message.created_at, { timeStyle: 'short' }));
			const createdAt = String(message.created_at || '');
			timestamp.dateTime = /^\d{4}-\d{2}-\d{2}$/.test(createdAt) ? `${createdAt}T12:00:00` : createdAt.includes('T') ? createdAt : `${createdAt.replace(' ', 'T')}Z`;
			timestamp.title = communityDate(message.created_at, { dateStyle: 'medium', timeStyle: 'short' });
			if (Number(message.has_audio)) {
				addText(bubble, 'p', 'chat-message-body', 'Voice message');
				const audio = document.createElement('audio');
				audio.controls = true;
				audio.preload = 'none';
				audio.src = `/api?action=community-message-audio&id=${encodeURIComponent(message.id)}${room === 'general' ? '&room=general' : ''}`;
				audio.setAttribute('aria-label', `Voice message from ${message.full_name}`);
				bubble.append(audio);
			} else addText(bubble, 'p', 'chat-message-body', message.body);
			bubble.prepend(meta);
			item.append(bubble);
			if (directChatId === null && room !== 'general' && Number(message.author_id) !== Number(communityData.user?.id)) {
				const actions = document.createElement('div');
				actions.className = 'chat-message-actions';
				for (const [mediaType, label] of [['audio', 'Voice call'], ['video', 'Video call']]) {
					const callButton = document.createElement('button');
					callButton.type = 'button';
					callButton.className = 'chat-message-call';
					callButton.textContent = label;
					callButton.addEventListener('click', () => void startCommunityCall(message.author_id, message.full_name, mediaType, room));
					actions.append(callButton);
				}
				item.append(actions);
			}
			list.append(item);
		}
		if (wasAtBottom) list.scrollTop = list.scrollHeight;
		list.setAttribute('aria-label', `${directMember?.name || (window.MWLocale?.translate(communityChatRooms[room].title) || communityChatRooms[room].title)} messages`);
		if (directChatId === null) void refreshChatRoomSummaries(room);
	} catch (error) {
		if (requestToken !== chatMessageLoadToken || byId('chatRoomSelect')?.value !== room || activeDirectChatId !== directChatId) return;
		renderedChatKey = '';
		renderedChatSignature = '';
		list.replaceChildren();
		addText(list, 'p', 'community-empty', error.message);
	}
}

function showCallPanel(title, status) {
	const panel = byId('chatCallPanel');
	if (panel) panel.hidden = false;
	if (byId('chatCallTitle')) byId('chatCallTitle').textContent = title;
	if (byId('chatCallStatus')) byId('chatCallStatus').textContent = status;
}

async function sendCallSignal(signalType, payload) {
	if (!communityCall?.id) return;
	try {
		await request('community-call-control', 'POST', { operation: 'signal', callId: communityCall.id, signalType, payload });
	} catch (error) {
		if (byId('chatCallStatus')) byId('chatCallStatus').textContent = error.message;
	}
}

async function createCallPeer(call, role) {
	const mediaDevices = navigator.mediaDevices;
	if (!mediaDevices?.getUserMedia || typeof RTCPeerConnection === 'undefined') throw new Error('Calls need a supported browser and a secure connection (HTTPS or localhost).');
	const { iceServers } = await request('community-call-config', 'GET');
	const stream = call.stream || await mediaDevices.getUserMedia({ audio: true, video: call.media_type === 'video' });
	if (role === 'prepare') {
		call.stream = stream;
		return;
	}
	if (!communityCall) throw new Error('The call is no longer available.');
	const peer = new RTCPeerConnection({ iceServers });
	call.stream = stream;
	communityCall.stream = stream;
	communityCall.peer = peer;
	communityCall.remoteCandidates = [];
	for (const track of stream.getTracks()) peer.addTrack(track, stream);
	const localVideo = byId('localCallVideo');
	const remoteVideo = byId('remoteCallVideo');
	if (localVideo) {
		localVideo.hidden = call.media_type !== 'video';
		localVideo.srcObject = call.media_type === 'video' ? stream : null;
	}
	if (remoteVideo) {
		remoteVideo.hidden = call.media_type !== 'video';
		remoteVideo.srcObject = null;
	}
	peer.onicecandidate = ({ candidate }) => {
		if (candidate) void sendCallSignal('ice', candidate.toJSON());
	};
	peer.ontrack = ({ streams }) => {
		const remoteStream = streams[0];
		if (!remoteStream) return;
		const audio = byId('remoteCallAudio');
		if (audio) audio.srcObject = remoteStream;
		if (remoteVideo && call.media_type === 'video') remoteVideo.srcObject = remoteStream;
	};
	peer.onconnectionstatechange = () => {
		if (!communityCall || communityCall.peer !== peer) return;
		const state = peer.connectionState;
		if (state === 'connected') {
			showCallPanel(`Call with ${call.other_name}`, 'Connected');
		} else if (state === 'failed') {
			showCallPanel(`Call with ${call.other_name}`, 'Connection failed. Check the network or TURN configuration.');
		} else if (state === 'disconnected') {
			showCallPanel(`Call with ${call.other_name}`, 'Connection interrupted; trying to reconnect…');
		}
	};
	if (role === 'caller') {
		const offer = await peer.createOffer();
		await peer.setLocalDescription(offer);
		await sendCallSignal('offer', peer.localDescription.toJSON());
	}
}

async function processCallSignal(signal) {
	const peer = communityCall?.peer;
	if (!peer || Number(signal.sender_id) === Number(communityData.user?.id)) return;
	if (signal.signal_type === 'ice') {
		if (!peer.remoteDescription) communityCall.remoteCandidates.push(signal.payload);
		else await peer.addIceCandidate(signal.payload);
		return;
	}
	if (signal.signal_type === 'offer' && communityCall.role === 'recipient') {
		await peer.setRemoteDescription(signal.payload);
		for (const candidate of communityCall.remoteCandidates.splice(0)) await peer.addIceCandidate(candidate);
		const answer = await peer.createAnswer();
		await peer.setLocalDescription(answer);
		await sendCallSignal('answer', peer.localDescription.toJSON());
		showCallPanel(`Call with ${communityCall.other_name}`, 'Connecting…');
	} else if (signal.signal_type === 'answer' && communityCall.role === 'caller') {
		await peer.setRemoteDescription(signal.payload);
		for (const candidate of communityCall.remoteCandidates.splice(0)) await peer.addIceCandidate(candidate);
		showCallPanel(`Call with ${communityCall.other_name}`, 'Connecting…');
	}
}

async function pollCallEvents() {
	if (!communityCall?.id || communityCall.polling) return;
	communityCall.polling = true;
	try {
		const result = await request('community-call-events', 'GET', { callId: communityCall.id, after: communityCall.lastSignalId });
		for (const signal of result.signals || []) {
			communityCall.lastSignalId = Math.max(communityCall.lastSignalId, Number(signal.id) || 0);
			await processCallSignal(signal);
		}
		if (['ended', 'declined', 'expired'].includes(result.call.status)) {
			const message = result.call.status === 'declined' ? 'The call was declined.' : result.call.status === 'expired' ? 'The call timed out.' : 'The call ended.';
			closeCommunityCall(message);
			return;
		}
		if (result.call.status === 'active' && !communityCall.heartbeatAt) {
			communityCall.heartbeatAt = Date.now();
			callHeartbeatTimer = window.setInterval(() => {
				if (communityCall?.id) void request('community-call-control', 'POST', { operation: 'heartbeat', callId: communityCall.id }).catch((error) => {
					if (byId('chatCallStatus')) byId('chatCallStatus').textContent = error.message;
				});
			}, 60_000);
		}
	} catch (error) {
		if (communityCall && byId('chatCallStatus')) byId('chatCallStatus').textContent = error.message;
	} finally {
		if (communityCall) communityCall.polling = false;
	}
}

function closeCommunityCall(message = '') {
	if (callEventsTimer) window.clearInterval(callEventsTimer);
	if (callHeartbeatTimer) window.clearInterval(callHeartbeatTimer);
	callEventsTimer = null;
	callHeartbeatTimer = null;
	if (communityCall?.peer) communityCall.peer.close();
	for (const track of communityCall?.stream?.getTracks() || []) track.stop();
	for (const id of ['localCallVideo', 'remoteCallVideo', 'remoteCallAudio']) {
		const media = byId(id);
		if (media) media.srcObject = null;
	}
	communityCall = null;
	if (byId('chatCallPanel')) byId('chatCallPanel').hidden = true;
	if (byId('chatCallStatus')) byId('chatCallStatus').textContent = '';
	if (message) showMessage('chatRoomStatus', message);
}

async function endCommunityCall() {
	const callId = communityCall?.id;
	closeCommunityCall();
	if (!callId) return;
	try { await request('community-call-control', 'POST', { operation: 'end', callId }); }
	catch (error) { showMessage('chatRoomStatus', error.message); }
}

async function startCommunityCall(recipientId, recipientName, mediaType, room) {
	if (communityCall) {
		showMessage('chatRoomStatus', 'Finish your current call before starting another.');
		return;
	}
	let call;
	try {
		call = { id: '', room, media_type: mediaType, other_name: recipientName, role: 'caller', lastSignalId: 0 };
		await createCallPeer(call, 'prepare');
		const result = await request('community-call-control', 'POST', { operation: 'create', room, recipientId, mediaType });
		call.id = result.callId;
		communityCall = call;
		showCallPanel(`${mediaType === 'video' ? 'Video' : 'Voice'} call with ${recipientName}`, 'Calling…');
		await createCallPeer(call, 'caller');
		callEventsTimer = window.setInterval(() => void pollCallEvents(), 1_200);
		void pollCallEvents();
	} catch (error) {
		if (communityCall) closeCommunityCall();
		for (const track of call?.stream?.getTracks() || []) track.stop();
		let message = error.message;
		if (call?.id) {
			try { await request('community-call-control', 'POST', { operation: 'end', callId: call.id }); }
			catch (cleanupError) { message += ` Call cleanup also failed: ${cleanupError.message}`; }
		}
		showMessage('chatRoomStatus', message);
	}
}

async function pollIncomingCalls() {
	if (!currentAccount || communityCall || pendingIncomingCall || appView?.hidden) return;
	try {
		const { calls } = await request('community-call-inbox', 'GET');
		if (!calls?.length || communityCall || pendingIncomingCall) return;
		pendingIncomingCall = calls[0];
		selectDashboardTab('community');
		selectCommunityTab('chat');
		selectChatRoom(pendingIncomingCall.room);
		const text = byId('incomingCallText');
		if (text) text.textContent = `${pendingIncomingCall.caller_name} is calling (${pendingIncomingCall.media_type === 'video' ? 'video' : 'voice'}).`;
		const panel = byId('incomingCallPanel');
		if (panel) panel.hidden = false;
	} catch (error) {
		showMessage('chatRoomStatus', error.message);
	}
}

async function acceptIncomingCall() {
	if (!pendingIncomingCall || communityCall) return;
	const incoming = pendingIncomingCall;
	try {
		await request('community-call-control', 'POST', { operation: 'accept', callId: incoming.id });
		communityCall = { ...incoming, id: incoming.id, media_type: incoming.media_type, other_name: incoming.caller_name, role: 'recipient', lastSignalId: 0 };
		if (byId('incomingCallPanel')) byId('incomingCallPanel').hidden = true;
		pendingIncomingCall = null;
		await createCallPeer(communityCall, 'recipient');
		showCallPanel(`Call with ${communityCall.other_name}`, 'Connecting…');
		callEventsTimer = window.setInterval(() => void pollCallEvents(), 1_200);
		void pollCallEvents();
	} catch (error) {
		closeCommunityCall();
		pendingIncomingCall = null;
		if (byId('incomingCallPanel')) byId('incomingCallPanel').hidden = true;
		let message = error.message;
		try { await request('community-call-control', 'POST', { operation: 'end', callId: incoming.id }); }
		catch (cleanupError) { message += ` Call cleanup also failed: ${cleanupError.message}`; }
		showMessage('chatRoomStatus', message);
	}
}

async function declineIncomingCall() {
	if (!pendingIncomingCall) return;
	const callId = pendingIncomingCall.id;
	pendingIncomingCall = null;
	if (byId('incomingCallPanel')) byId('incomingCallPanel').hidden = true;
	try { await request('community-call-control', 'POST', { operation: 'decline', callId }); }
	catch (error) { showMessage('chatRoomStatus', error.message); }
}

function startCallInboxPolling() {
	if (callInboxTimer) return;
	callInboxTimer = window.setInterval(() => void pollIncomingCalls(), 2_500);
	void pollIncomingCalls();
}

function marketplaceCurrencyForCurrentUser() {
	return ({ GH: 'GHS', US: 'USD' })[String(currentAccount?.countryCode || '').toUpperCase()] || '';
}

async function attachMarketplacePhoto(values, file) {
	if (!(file instanceof File) || !file.size) return;
	if (file.size > 2 * 1024 * 1024) throw new Error('Choose an item photo that is 2 MB or smaller.');
	if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) throw new Error('Choose a JPEG, PNG, or WebP item photo.');
	values.imageMime = file.type;
	values.imageBase64 = await blobToBase64(file);
}

async function recordVoiceMessage() {
	const button = byId('voiceRecordButton');
	if (activeDirectChatId !== null) {
		showMessage('chatMessageStatus', 'Voice notes are available in community rooms. Private messages currently support text.');
		return;
	}
	if (!button || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
		showMessage('chatMessageStatus', 'Voice recording needs a supported browser and a secure connection (HTTPS or localhost).');
		return;
	}
	if (voiceRecorder?.state === 'recording') {
		voiceRecorder.stop();
		button.disabled = true;
		return;
	}
	try {
		voiceRecordingStream = await navigator.mediaDevices.getUserMedia({ audio: true });
		const mimeType = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4'].find((type) => MediaRecorder.isTypeSupported(type));
		voiceRecorder = new MediaRecorder(voiceRecordingStream, mimeType ? { mimeType } : undefined);
		voiceRecordingChunks = [];
		voiceRecorder.ondataavailable = (event) => { if (event.data.size) voiceRecordingChunks.push(event.data); };
		voiceRecorder.onerror = (event) => showMessage('chatMessageStatus', event.error?.message || 'The voice recording failed.');
		voiceRecorder.onstop = async () => {
			window.clearTimeout(voiceRecordingTimer);
			voiceRecordingTimer = null;
			for (const track of voiceRecordingStream?.getTracks() || []) track.stop();
			voiceRecordingStream = null;
			button.disabled = false;
			button.textContent = 'Record voice';
			const blob = new Blob(voiceRecordingChunks, { type: voiceRecorder.mimeType || 'audio/webm' });
			voiceRecorder = null;
			voiceRecordingChunks = [];
			if (!blob.size) { showMessage('chatMessageStatus', 'No audio was recorded. Try again.'); return; }
			if (blob.size > 1.5 * 1024 * 1024) { showMessage('chatMessageStatus', 'That recording is larger than 1.5 MB. Record a shorter message.'); return; }
			button.disabled = true;
			try {
				if (activeDirectChatId !== null) throw new Error('Voice notes are available in community rooms. Private messages currently support text.');
				const result = await request('community-voice', 'POST', { room: byId('chatRoomSelect').value, audioMime: blob.type.split(';')[0], audioBase64: await blobToBase64(blob) });
				showMessage('chatMessageStatus', result.message, true);
				await loadChatMessages();
			} catch (error) { showMessage('chatMessageStatus', error.message); }
			finally { button.disabled = false; }
		};
		voiceRecorder.start(250);
		button.textContent = 'Stop and send';
		showMessage('chatMessageStatus', 'Recording… Select “Stop and send” when finished.');
		voiceRecordingTimer = window.setTimeout(() => {
			if (voiceRecorder?.state === 'recording') voiceRecorder.stop();
		}, 60_000);
	} catch (error) {
		for (const track of voiceRecordingStream?.getTracks() || []) track.stop();
		voiceRecordingStream = null;
		showMessage('chatMessageStatus', error.name === 'NotAllowedError' ? 'Microphone permission was denied.' : error.message || 'Could not start voice recording.');
	}
}

function renderMarketplaceListings() {
	const list = byId('marketplaceListings');
	if (!list) return;
	list.replaceChildren();
	const listings = communityData.listings || [];
	if (!listings.length) {
		addText(list, 'p', 'community-empty', 'No gear has been listed yet. Add the first item for sale.');
		return;
	}
	for (const listing of listings) {
		const card = document.createElement('article');
		card.className = 'marketplace-item';
		const isPricedListing = listing.price_amount !== null && listing.price_amount !== '' && Number.isFinite(Number(listing.price_amount)) && Boolean(listing.currency);
		if (Number(listing.has_image)) {
			const image = document.createElement('img');
			image.className = 'marketplace-image';
			image.src = `/api?action=marketplace-image&id=${encodeURIComponent(listing.id)}`;
			image.alt = `${listing.title} for sale`;
			image.loading = 'lazy';
			card.append(image);
		}
		addText(card, 'span', 'marketplace-category', ({ instrument: 'Instrument', equipment: 'Audio equipment', accessory: 'Accessory', other: 'Other' })[listing.category] || 'Music gear');
		addText(card, 'h4', '', listing.title);
		if (isPricedListing) {
			addText(card, 'strong', 'marketplace-price', formatMarketplacePrice(listing.price_amount, listing.currency));
			addText(card, 'small', 'marketplace-stock', Number(listing.stock) > 0 ? `${listing.stock} available · seller-arranged delivery` : 'Sold out');
		} else if (listing.price) addText(card, 'strong', 'marketplace-price', listing.price);
		addText(card, 'p', 'gig-meta', listing.location);
		addText(card, 'p', '', listing.description);
		addText(card, 'small', 'gig-poster', `Listed by ${listing.full_name}`);
		if (isPricedListing && Number(listing.stock) > 0 && Number(listing.seller_id) !== Number(communityData.user?.id)) {
			const buy = document.createElement('button');
			buy.type = 'button';
			buy.className = 'marketplace-buy-button';
			buy.textContent = 'Buy with Paystack';
			buy.addEventListener('click', () => openMarketplaceCheckout(listing));
			card.append(buy);
		}
		if (listing.contact_email) {
			const contact = document.createElement('a');
			contact.className = 'text-button';
			contact.href = `mailto:${encodeURIComponent(listing.contact_email)}?subject=${encodeURIComponent(`Musicians World: ${listing.title}`)}`;
			contact.textContent = 'Contact seller';
			card.append(contact);
		}
		if (Number(listing.seller_id) === Number(communityData.user?.id) || communityData.user?.role === 'admin') {
			addCommunityAction(card, 'Remove listing', async () => {
				if (!window.confirm(`Remove "${listing.title}" from the marketplace?`)) return;
				try { await request('marketplace-delete', 'POST', { id: listing.id }); await loadCommunity(); }
				catch (error) { window.alert(error.message); }
			}, true);
		}
		list.append(card);
	}
}

function formatMarketplacePrice(amount, currency) {
	try { return new Intl.NumberFormat(undefined, { style: 'currency', currency: String(currency), minimumFractionDigits: 2 }).format(Number(amount)); }
	catch { return `${Number(amount).toFixed(2)} ${currency}`; }
}

function openMarketplaceCheckout(listing) {
	const dialog = byId('marketplaceCheckoutDialog');
	if (!dialog || typeof dialog.showModal !== 'function') {
		showMessage('marketplaceMessage', 'Secure checkout is not available in this browser.');
		return;
	}
	byId('checkoutListingId').value = String(listing.id);
	byId('checkoutQuantity').max = String(Math.min(20, Number(listing.stock) || 1));
	byId('checkoutQuantity').value = '1';
	byId('marketplaceCheckoutItem').textContent = `${listing.title} · ${formatMarketplacePrice(listing.price_amount, listing.currency)} each. Delivery is arranged with the seller.`;
	showMessage('marketplaceCheckoutMessage', '');
	dialog.showModal();
}

function renderMarketplaceOrders(data) {
	const sellerList = byId('marketplaceOrders');
	const purchaseList = byId('marketplacePurchases');
	if (!sellerList || !purchaseList) return;
	sellerList.replaceChildren();
	purchaseList.replaceChildren();
	const sellerOrders = data.sellerOrders || [];
	const buyerOrders = data.buyerOrders || [];
	if (!sellerOrders.length) addText(sellerList, 'p', 'community-empty', 'No customer orders yet.');
	for (const order of sellerOrders) {
		const item = document.createElement('article');
		item.className = 'marketplace-order';
		addText(item, 'strong', '', order.title);
		addText(item, 'span', 'marketplace-order-status', `${order.status.toUpperCase()} · ${formatMarketplacePrice(Number(order.amount_minor) / 100, order.currency)} · Qty ${order.quantity}`);
		addText(item, 'span', '', `${order.buyer_name} · ${order.buyer_phone} · ${order.buyer_email}`);
		addText(item, 'span', '', `Deliver to: ${order.delivery_address}${order.delivery_note ? ` · Note: ${order.delivery_note}` : ''}`);
		const nextStatus = ({ paid: 'packing', packing: 'shipped', shipped: 'delivered' })[order.status];
		if (nextStatus) {
			const update = document.createElement('button');
			update.type = 'button';
			update.className = 'text-button';
			update.textContent = nextStatus === 'packing' ? 'Start preparing' : nextStatus === 'shipped' ? 'Mark shipped' : 'Mark delivered';
			update.addEventListener('click', async () => {
				update.disabled = true;
				try {
					const result = await request('marketplace-order-status', 'POST', { orderId: order.id, status: nextStatus });
					await loadMarketplaceOrders();
					showMessage('marketplaceMessage', result.message, true);
				} catch (error) {
					showMessage('marketplaceMessage', error.message);
					update.disabled = false;
				}
			});
			item.append(update);
		}
		sellerList.append(item);
	}
	if (!buyerOrders.length) addText(purchaseList, 'p', 'community-empty', 'Your purchases will appear here.');
	for (const order of buyerOrders) {
		const item = document.createElement('article');
		item.className = 'marketplace-order';
		addText(item, 'strong', '', order.title);
		addText(item, 'span', 'marketplace-order-status', `${order.status.toUpperCase()} · ${formatMarketplacePrice(Number(order.amount_minor) / 100, order.currency)} · Qty ${order.quantity}`);
		addText(item, 'span', '', `Seller: ${order.seller_name}`);
		if (order.status === 'pending') {
			const verify = document.createElement('button');
			verify.type = 'button';
			verify.className = 'text-button';
			verify.textContent = 'Verify payment';
			verify.addEventListener('click', async () => {
				verify.disabled = true;
				try { await verifyMarketplacePayment(order.reference); }
				catch (error) { showMessage('marketplaceMessage', error.message); }
				finally { verify.disabled = false; }
			});
			item.append(verify);
		}
		purchaseList.append(item);
	}
}

async function loadMarketplaceOrders() {
	if (!currentAccount || !byId('marketplaceOrders')) return;
	try { renderMarketplaceOrders(await request('marketplace-orders', 'GET')); }
	catch (error) {
		for (const id of ['marketplaceOrders', 'marketplacePurchases']) {
			const list = byId(id);
			if (list) { list.replaceChildren(); addText(list, 'p', 'community-empty', error.message); }
		}
	}

	async function verifyMarketplacePayment(reference) {
		const result = await request('marketplace-verify', 'GET', { reference });
		showMessage('marketplaceMessage', result.message, Boolean(result.paid));
		await loadMarketplaceOrders();
		return result;
	}
}

function weatherDescription(code) {
	if (code === 0) return ['Clear sky', '☀'];
	if (code === 1) return ['Mainly clear', '🌤'];
	if (code === 2) return ['Partly cloudy', '⛅'];
	if (code === 3) return ['Overcast', '☁'];
	if ([45, 48].includes(code)) return ['Foggy', '🌫'];
	if ([51, 53, 55, 56, 57].includes(code)) return ['Drizzle', '🌦'];
	if ([61, 63, 65, 66, 67, 80, 81, 82].includes(code)) return ['Rain showers', '🌧'];
	if ([71, 73, 75, 77, 85, 86].includes(code)) return ['Snow', '❄'];
	if ([95, 96, 99].includes(code)) return ['Thunderstorms', '⛈'];
	return ['Current conditions', '🌤'];
}

function displayWeather(data, place, unit) {
	const current = data.current;
	if (!current || !Number.isFinite(Number(current.temperature_2m))) throw new Error('Weather details are not available for this location right now.');
	if (typeof data.timezone === 'string' && data.timezone) worldTimeZoneId = data.timezone;
	const [label, icon] = weatherDescription(Number(current.weather_code));
	byId('weatherTemperature').textContent = `${Math.round(Number(current.temperature_2m))}°${unit === 'fahrenheit' ? 'F' : 'C'}`;
	byId('weatherDescription').textContent = label;
	byId('weatherPlace').textContent = place || 'Your local area';
	byId('weatherSymbol').textContent = icon;
	showMessage('weatherMessage', '');
}

async function fetchWeather(latitude, longitude, place) {
	const region = new Intl.Locale(navigator.language || 'en').region;
	const unit = ['US', 'BS', 'BZ', 'KY', 'LR', 'PW'].includes(region) ? 'fahrenheit' : 'celsius';
	const url = new URL('https://api.open-meteo.com/v1/forecast');
	url.search = new URLSearchParams({ latitude: String(latitude), longitude: String(longitude), current: 'temperature_2m,weather_code', temperature_unit: unit, timezone: 'auto' });
	const response = await fetch(url);
	if (!response.ok) throw new Error('Could not load local weather. Try again in a moment.');
	const data = await response.json();
	displayWeather(data, place, unit);
	localStorage.setItem('mw-weather-location', JSON.stringify({ latitude, longitude, place }));
}

async function requestCountryWeather(country) {
	if (!country) return false;
	showMessage('weatherMessage', `Finding local weather for ${country}…`);
	try {
		const url = new URL('https://geocoding-api.open-meteo.com/v1/search');
		url.search = new URLSearchParams({ name: country, count: '1', language: navigator.language?.slice(0, 2) || 'en', format: 'json' });
		const response = await fetch(url);
		if (!response.ok) throw new Error('Could not look up the selected country.');
		const result = await response.json();
		const match = result.results?.[0];
		if (!match) throw new Error('Weather for the selected country could not be found.');
		await fetchWeather(match.latitude, match.longitude, [match.name, match.country].filter(Boolean).join(', '));
		detectedCountry = String(match.country || country);
		byId('worldCountry').textContent = `Country: ${countryFlag(currentAccount?.countryCode)} ${detectedCountry}`.trim();
		return true;
	} catch (error) {
		showMessage('weatherMessage', error.message);
		return false;
	}
}

async function detectCountry(latitude, longitude) {
	const output = byId('worldCountry');
	if (!output) return '';
	output.textContent = 'Country: detecting…';
	try {
		const url = new URL('https://api.bigdatacloud.net/data/reverse-geocode-client');
		url.search = new URLSearchParams({ latitude: String(latitude), longitude: String(longitude), localityLanguage: navigator.language?.slice(0, 2) || 'en' });
		const response = await fetch(url);
		if (!response.ok) throw new Error('Country lookup unavailable');
		const location = await response.json();
		const country = String(location.countryName || '').trim();
		if (!country) throw new Error('Country not found');
		detectedCountry = country;

		const profileCountry = byId('profileCountry');
		const countryOptions = byId('countryOptions');
		if (countryOptions && ![...countryOptions.options].some((option) => option.value === country)) countryOptions.add(new Option(country, country));
		const countryFilter = byId('musicianCountryFilter');
		if (countryFilter && ![...countryFilter.options].some((option) => option.value === country)) countryFilter.add(new Option(country, country));
		if (profileCountry && !profileCountry.value) profileCountry.value = country;
		output.textContent = `Country: ${country}`;
		return country;
	} catch {
		output.textContent = 'Country: unavailable';
		return '';
	}
}

function initializeWorldWidgets() {
	const updateClock = () => {
		const zone = worldTimeZoneId || Intl.DateTimeFormat().resolvedOptions().timeZone || 'Local time';
		const locale = communityData.profile?.language || navigator.language;
		byId('worldDate').textContent = new Intl.DateTimeFormat(locale, { dateStyle: 'full', timeZone: zone }).format(new Date());
		byId('worldClock').textContent = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', timeZoneName: 'short', timeZone: zone }).format(new Date());
		byId('worldTimeZone').textContent = zone.replaceAll('_', ' ');
	};
	updateClock();
	if (!window.worldClockTimer) window.worldClockTimer = setInterval(updateClock, 30_000);
	const cached = localStorage.getItem('mw-weather-location');
	if (cached) {
		try { const location = JSON.parse(cached); void fetchWeather(location.latitude, location.longitude, location.place).catch((error) => showMessage('weatherMessage', error.message)); }
		catch { localStorage.removeItem('mw-weather-location'); }
	} else {
		byId('weatherDescription').textContent = 'Set your location for local weather';
		byId('weatherMessage').textContent = 'Allow location access for local weather, or use your signup country as an approximate location. Coordinates go to Open-Meteo and BigDataCloud.';
		requestCurrentWeatherLocation();
	}
}

function requestCurrentWeatherLocation() {
	if (!navigator.geolocation) {
		byId('worldCountry').textContent = `Country: ${countryFlag(currentAccount?.countryCode)} ${currentAccount?.country || 'location detection unavailable'}`.trim();
		if (!currentAccount?.country) showMessage('weatherMessage', 'This browser does not provide location access. Search for a city instead.');
		else void requestCountryWeather(currentAccount.country);
		return;
	}
	showMessage('weatherMessage', 'Waiting for your location permission…');
	navigator.geolocation.getCurrentPosition(async ({ coords }) => {
		void detectCountry(coords.latitude, coords.longitude);
		try { await fetchWeather(coords.latitude, coords.longitude, 'Your current location'); }
		catch (error) { showMessage('weatherMessage', error.message); }
	}, (error) => {
		const message = error.code === error.PERMISSION_DENIED ? 'Location access was declined. Search for your city to get local weather.' : 'Could not read your location. Search for your city instead.';
		byId('worldCountry').textContent = `Country: ${countryFlag(currentAccount?.countryCode)} ${currentAccount?.country || 'location permission needed'}`.trim();
		if (currentAccount?.country) void requestCountryWeather(currentAccount.country);
		else showMessage('weatherMessage', message);
	}, { enableHighAccuracy: false, timeout: 12_000, maximumAge: 30 * 60 * 1000 });
}

byId('weatherLocationButton')?.addEventListener('click', requestCurrentWeatherLocation);

byId('weatherSearchForm')?.addEventListener('submit', async (event) => {
	event.preventDefault();
	const place = byId('weatherPlaceSearch').value.trim();
	showMessage('weatherMessage', 'Finding local weather…');
	try {
		const url = new URL('https://geocoding-api.open-meteo.com/v1/search');
		url.search = new URLSearchParams({ name: place, count: '1', language: navigator.language?.slice(0, 2) || 'en', format: 'json' });
		const response = await fetch(url);
		if (!response.ok) throw new Error('Could not search for that place.');
		const result = await response.json();
		const match = result.results?.[0];
		if (!match) throw new Error('No matching city found. Try adding its country name.');
		await fetchWeather(match.latitude, match.longitude, [match.name, match.country].filter(Boolean).join(', '));
		byId('worldCountry').textContent = `Country: ${match.country || 'unavailable'}`;
		if (match.country) {
			detectedCountry = match.country;
			const profileCountry = byId('profileCountry');
			if (profileCountry && !profileCountry.value) profileCountry.value = match.country;
			const options = byId('countryOptions');
			if (options && ![...options.options].some((option) => option.value === match.country)) options.add(new Option(match.country, match.country));
			const filter = byId('musicianCountryFilter');
			if (filter && ![...filter.options].some((option) => option.value === match.country)) filter.add(new Option(match.country, match.country));
		}
		byId('weatherSearchForm').reset();
	} catch (error) { showMessage('weatherMessage', error.message); }
});

if (appView) {
	if (localStorage.getItem('mw-theme-version') !== '2') {
		localStorage.setItem('mw-theme', 'dark');
		localStorage.setItem('mw-theme-version', '2');
	}
	const savedTheme = localStorage.getItem('mw-theme') || 'dark';
	appView.classList.toggle('theme-dark', savedTheme === 'dark');
	const themeToggle = byId('themeToggle');
	const updateThemeToggle = (isDark) => {
		themeToggle.setAttribute('aria-pressed', String(isDark));
		themeToggle.setAttribute('aria-label', `Switch to ${isDark ? 'light' : 'dark'} mode`);
		themeToggle.querySelector('.theme-toggle-label').textContent = isDark ? 'Light mode' : 'Dark mode';
		themeToggle.querySelector('.theme-toggle-icon').textContent = isDark ? '☼' : '☾';
	};
	updateThemeToggle(savedTheme === 'dark');
	themeToggle?.addEventListener('click', () => {
		const enabled = appView.classList.toggle('theme-dark');
		localStorage.setItem('mw-theme', enabled ? 'dark' : 'light');
		updateThemeToggle(enabled);
	});
}

document.querySelectorAll('[data-scroll-target]').forEach((button) => button.addEventListener('click', () => {
	selectDashboardTab(button.dataset.scrollTarget === 'accountServices' ? 'accountServices' : button.dataset.scrollTarget);
	byId(button.dataset.scrollTarget)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}));

document.querySelectorAll('[data-dashboard-tab]').forEach((button) => {
	button.addEventListener('click', () => selectDashboardTab(button.dataset.dashboardTab));
});

document.querySelectorAll('[data-open-dashboard-view]').forEach((button) => {
	button.addEventListener('click', () => {
		const view = button.dataset.openDashboardView;
		const panel = view === 'learning' ? 'learningDashboard' : view === 'explore' ? 'exploreDashboard' : '';
		if (panel) selectDashboardTab(panel);
	});
});

function filterExploreCards() {
	const search = byId('exploreSearch');
	const cards = Array.from(document.querySelectorAll('#exploreCardGrid [data-explore-category]'));
	const selected = document.querySelector('[data-explore-filter].active')?.dataset.exploreFilter || 'all';
	const query = search?.value.trim().toLocaleLowerCase() || '';
	let visibleCount = 0;
	for (const card of cards) {
		const matchesCategory = selected === 'all' || card.dataset.exploreCategory === selected;
		const matchesQuery = !query || card.textContent.toLocaleLowerCase().includes(query);
		card.hidden = !(matchesCategory && matchesQuery);
		if (!card.hidden) visibleCount += 1;
	}
	const count = byId('exploreResultCount');
	if (count) count.textContent = `${visibleCount} ${visibleCount === 1 ? 'section' : 'sections'}`;
	const empty = byId('exploreEmpty');
	if (empty) empty.hidden = visibleCount > 0;
}

byId('exploreSearch')?.addEventListener('input', filterExploreCards);
document.querySelectorAll('[data-explore-filter]').forEach((button) => {
	button.addEventListener('click', () => {
		for (const filter of document.querySelectorAll('[data-explore-filter]')) {
			const selected = filter === button;
			filter.classList.toggle('active', selected);
			filter.setAttribute('aria-pressed', String(selected));
		}
		filterExploreCards();
	});
});
filterExploreCards();

function filterWorkspaceLearningResources() {
	const search = byId('workspaceLearningSearch');
	const cards = Array.from(document.querySelectorAll('#workspaceLearningResources [data-learning-resource-category]'));
	const selected = document.querySelector('[data-learning-resource-filter].active')?.dataset.learningResourceFilter || 'all';
	const query = search?.value.trim().toLocaleLowerCase() || '';
	let visibleCount = 0;
	for (const card of cards) {
		const matchesCategory = selected === 'all' || card.dataset.learningResourceCategory === selected;
		const matchesQuery = !query || card.textContent.toLocaleLowerCase().includes(query);
		card.hidden = !(matchesCategory && matchesQuery);
		if (!card.hidden) visibleCount += 1;
	}
	const count = byId('learningResourceCount');
	if (count) count.textContent = `${visibleCount} ${visibleCount === 1 ? 'resource' : 'resources'}`;
	const empty = byId('learningResourceEmpty');
	if (empty) empty.hidden = visibleCount > 0;
}

byId('workspaceLearningSearch')?.addEventListener('input', filterWorkspaceLearningResources);
document.querySelectorAll('[data-learning-resource-filter]').forEach((button) => {
	button.addEventListener('click', () => {
		for (const filter of document.querySelectorAll('[data-learning-resource-filter]')) {
			const selected = filter === button;
			filter.classList.toggle('active', selected);
			filter.setAttribute('aria-pressed', String(selected));
		}
		filterWorkspaceLearningResources();
	});
});
filterWorkspaceLearningResources();

byId('trackShareForm')?.addEventListener('submit', async (event) => {
	event.preventDefault();
	const form = event.currentTarget;
	const button = form.querySelector('[type="submit"]');
	button.disabled = true;
	showMessage('trackShareMessage', '');
	try {
		const values = formValues(form);
		const selectedFile = values.audioFile;
		delete values.audioFile;
		if (selectedFile instanceof File && selectedFile.size) {
			if (selectedFile.size > 3 * 1024 * 1024) throw new Error('Choose an audio file that is 3 MB or smaller.');
			const dataUrl = await new Promise((resolve, reject) => {
				const reader = new FileReader();
				reader.onload = () => resolve(String(reader.result || ''));
				reader.onerror = () => reject(new Error('The audio file could not be read.'));
				reader.readAsDataURL(selectedFile);
			});
			values.audioBase64 = String(dataUrl).split(',')[1] || '';
			const extensionMime = { mp3: 'audio/mpeg', m4a: 'audio/mp4', mp4: 'audio/mp4', ogg: 'audio/ogg', oga: 'audio/ogg', wav: 'audio/wav', webm: 'audio/webm' }[selectedFile.name.split('.').pop().toLowerCase()];
			const normalizedMime = { 'audio/mp3': 'audio/mpeg', 'audio/x-wav': 'audio/wav', 'audio/wave': 'audio/wav', 'audio/x-m4a': 'audio/mp4' }[selectedFile.type] || selectedFile.type;
			values.audioMime = ['audio/mpeg', 'audio/mp4', 'audio/ogg', 'audio/wav', 'audio/webm'].includes(normalizedMime) ? normalizedMime : extensionMime || '';
		}
		const result = await request('community-track', 'POST', values);
		form.reset();
		showMessage('trackShareMessage', result.message, true);
		await loadCommunity();
	} catch (error) { showMessage('trackShareMessage', error.message); }
	finally { button.disabled = false; }
});

document.querySelectorAll('[data-community-tab]').forEach((button) => {
	button.addEventListener('click', () => {
		selectCommunityTab(button.dataset.communityTab);
		if (button.dataset.communityTab === 'chat') {
			void loadChatMembership().then(() => {
				void loadChatMessages();
				void refreshChatRoomSummaries();
			});
		}
	});
});
byId('musicianCountryFilter')?.addEventListener('change', () => renderMusicianDirectory());
byId('musicianGrid')?.addEventListener('click', (event) => {
	const button = event.target.closest('[data-booking-recipient]');
	if (!button) return;
	selectDashboardTab('community');
	selectCommunityTab('bookingRequests');
	byId('bookingRecipient').value = button.dataset.bookingRecipient;
	byId('bookingEventType').focus();
	byId('bookingRequestForm').scrollIntoView({ behavior: 'smooth', block: 'center' });
});
document.querySelectorAll('[data-open-community-tab]').forEach((button) => {
	button.addEventListener('click', () => {
		const tab = button.dataset.openCommunityTab;
		selectDashboardTab('community');
		selectCommunityTab(tab);
		if (tab === 'chat') {
			void loadChatMembership().then(() => {
				void loadChatMessages();
				void refreshChatRoomSummaries();
			});
		}
		byId(tab === 'chat' ? 'chatTab' : 'community').scrollIntoView({ behavior: 'smooth', block: 'start' });
	});
});

byId('communityPostForm')?.addEventListener('submit', async (event) => {
	event.preventDefault();
	const form = event.currentTarget;
	const button = form.querySelector('[type="submit"]');
	button.disabled = true;
	showMessage('communityPostMessage', '');
	try {
		const result = await request('community-post', 'POST', formValues(form));
		form.reset();
		showMessage('communityPostMessage', result.message, true);
		await loadCommunity();
	} catch (error) { showMessage('communityPostMessage', error.message); }
	finally { button.disabled = false; }
});

byId('communityGigForm')?.addEventListener('submit', async (event) => {
	event.preventDefault();
	const form = event.currentTarget;
	const button = form.querySelector('[type="submit"]');
	button.disabled = true;
	showMessage('communityGigMessage', '');
	try {
		const result = await request('community-gig', 'POST', formValues(form));
		form.reset();
		showMessage('communityGigMessage', result.message, true);
		await loadCommunity();
	} catch (error) { showMessage('communityGigMessage', error.message); }
	finally { button.disabled = false; }
});

byId('bookingRequestForm')?.addEventListener('submit', async (event) => {
	event.preventDefault();
	const form = event.currentTarget;
	const button = form.querySelector('[type="submit"]');
	button.disabled = true;
	showMessage('bookingRequestMessage', '');
	try {
		const result = await request('booking-request', 'POST', formValues(form));
		form.reset();
		showMessage('bookingRequestMessage', result.message, true);
		await loadCommunity();
	} catch (error) {
		showMessage('bookingRequestMessage', error.message);
	} finally {
		button.disabled = false;
	}
});

byId('chatRoomSelect')?.addEventListener('change', () => {
	selectChatRoom(byId('chatRoomSelect').value);
	void loadChatMessages();
});
byId('chatMessageBody')?.addEventListener('keydown', (event) => {
	if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
		event.preventDefault();
		byId('chatMessageForm')?.requestSubmit();
	}
});
byId('chatMessageForm')?.addEventListener('submit', async (event) => {
	event.preventDefault();
	const button = event.currentTarget.querySelector('[type="submit"]');
	const body = byId('chatMessageBody').value.trim();
	if (!body) {
		showMessage('chatMessageStatus', 'Write a message or record a voice note first.');
		return;
	}
	button.disabled = true;
	showMessage('chatMessageStatus', '');
	try {
		const room = byId('chatRoomSelect').value;
		const directRecipientId = activeDirectChatId;
		const result = directRecipientId === null
			? await request('community-message', 'POST', { room, body })
			: await request('direct-message', 'POST', { recipientId: directRecipientId, body });
		byId('chatMessageForm').reset();
		showMessage('chatMessageStatus', result.message, true);
		await loadChatMessages();
		if (directRecipientId === null) await refreshChatRoomSummaries(room);
	} catch (error) { showMessage('chatMessageStatus', error.message); }
	finally { button.disabled = false; }
});

byId('voiceRecordButton')?.addEventListener('click', () => void recordVoiceMessage());
byId('endCallButton')?.addEventListener('click', () => void endCommunityCall());
byId('acceptCallButton')?.addEventListener('click', () => void acceptIncomingCall());
byId('declineCallButton')?.addEventListener('click', () => void declineIncomingCall());

byId('marketplaceForm')?.addEventListener('submit', async (event) => {
	event.preventDefault();
	const form = event.currentTarget;
	const button = form.querySelector('[type="submit"]');
	button.disabled = true;
	showMessage('marketplaceMessage', '');
	try {
		const values = formValues(form);
		const imageFile = values.imageFile;
		delete values.imageFile;
		await attachMarketplacePhoto(values, imageFile);
		const result = await request('marketplace-listing', 'POST', values);
		form.reset();
		showMessage('marketplaceMessage', result.message, true);
		await loadCommunity();
	} catch (error) { showMessage('marketplaceMessage', error.message); }
	finally { button.disabled = !marketplaceCurrencyForCurrentUser(); }
});

byId('cancelMarketplaceCheckout')?.addEventListener('click', () => byId('marketplaceCheckoutDialog')?.close());
byId('marketplaceCheckoutForm')?.addEventListener('submit', async (event) => {
	event.preventDefault();
	const form = event.currentTarget;
	const button = form.querySelector('[type="submit"]');
	button.disabled = true;
	showMessage('marketplaceCheckoutMessage', '');
	try {
		const result = await request('marketplace-checkout', 'POST', formValues(form));
		location.assign(result.checkoutUrl);
	} catch (error) { showMessage('marketplaceCheckoutMessage', error.message); }
	finally { button.disabled = false; }
});

byId('trackMediaType')?.addEventListener('change', (event) => {
	const video = event.currentTarget.value === 'video';
	byId('trackAudioFileField').hidden = video;
	if (video) byId('trackAudioFile').value = '';
});

byId('musicianProfileForm')?.addEventListener('submit', async (event) => {
	event.preventDefault();
	const form = event.currentTarget;
	const button = form.querySelector('[type="submit"]');
	button.disabled = true;
	showMessage('profileMessage', '');
	try {
		const values = formValues(form);
		const imageFile = values.avatarFile;
		delete values.avatarFile;
		values.removeAvatar = byId('removeProfileAvatar').checked;
		await attachProfilePhoto(values, imageFile);
		const result = await request('update-musician-profile', 'POST', values);
		setPreferredLanguage(values.language);
		showMessage('profileMessage', result.message, true);
		await loadCommunity();
	} catch (error) { showMessage('profileMessage', error.message); }
	finally { button.disabled = false; }
});

byId('adminProfileForm')?.addEventListener('submit', async (event) => {
	event.preventDefault();
	if (communityData.user?.role !== 'admin') return;
	const form = event.currentTarget;
	const button = form.querySelector('[type="submit"]');
	button.disabled = true;
	showMessage('adminProfileMessage', '');
	try {
		const profile = communityData.profile || {};
		const imageFile = byId('adminProfileFile').files?.[0];
		const values = {
			location: profile.location || '',
			country: profile.country || '',
			memberType: profile.member_type || 'viewer',
			avatarPreset: profile.avatar_preset || 'guitar',
			instruments: profile.instruments || '',
			genres: profile.genres || '',
			publicName: byId('adminPublicDisplayName').value.trim(),
			bio: byId('adminProfileBio').value.trim(),
			contactEmail: profile.contact_email || '',
			language: profile.language || 'en',
			shareLocation: Boolean(profile.share_location),
			latitude: profile.latitude ?? '',
			longitude: profile.longitude ?? '',
			removeAvatar: byId('adminRemoveProfileAvatar').checked && !(imageFile instanceof File && imageFile.size),
		};
		await attachProfilePhoto(values, imageFile);
		const result = await request('update-musician-profile', 'POST', values);
		byId('adminProfileFile').value = '';
		byId('adminRemoveProfileAvatar').checked = false;
		showMessage('adminProfileMessage', result.message, true);
		await loadCommunity();
	} catch (error) {
		showMessage('adminProfileMessage', error.message);
	} finally {
		button.disabled = false;
	}
});

byId('adminProfileFile')?.addEventListener('change', (event) => {
	const file = event.currentTarget.files?.[0];
	if (!file) return renderAdminProfile();
	const preview = byId('adminProfilePreview');
	preview.replaceChildren();
	const image = document.createElement('img');
	image.src = URL.createObjectURL(file);
	image.alt = 'Selected admin profile picture preview';
	image.onload = () => URL.revokeObjectURL(image.src);
	preview.append(image);
});

byId('profileAvatarPreset')?.addEventListener('change', renderProfileAvatar);
byId('profileAvatarFile')?.addEventListener('change', (event) => {
	const file = event.currentTarget.files?.[0];
	if (!file) return renderProfileAvatar();
	const preview = byId('profileAvatarPreview');
	preview.replaceChildren();
	const image = document.createElement('img');
	image.src = URL.createObjectURL(file);
	image.alt = 'Selected profile picture preview';
	image.onload = () => URL.revokeObjectURL(image.src);
	preview.append(image);
});
byId('profileLocationButton')?.addEventListener('click', () => {
	if (!navigator.geolocation) { showMessage('profileMessage', 'Location access is not available in this browser.'); return; }
	showMessage('profileMessage', 'Waiting for your location permission…');
	navigator.geolocation.getCurrentPosition(({ coords }) => {
		byId('profileLatitude').value = String(coords.latitude);
		byId('profileLongitude').value = String(coords.longitude);
		showMessage('profileMessage', 'Location ready. It stays private unless you check the explicit sharing consent.', true);
	}, (error) => {
		const message = error.code === error.PERMISSION_DENIED ? 'Location permission was denied. You can still enter your city manually.' : 'Could not read your location. You can still enter your city manually.';
		showMessage('profileMessage', message);
	}, { enableHighAccuracy: false, timeout: 12_000, maximumAge: 5 * 60 * 1000 });
});

const gigDate = byId('gigDate');
if (gigDate) gigDate.min = new Date().toISOString().slice(0, 10);

function openKeyStore() {
	return new Promise((resolve, reject) => {
		const opening = indexedDB.open('northstar-signatures', 1);
		opening.onupgradeneeded = () => opening.result.createObjectStore('keys');
		opening.onsuccess = () => resolve(opening.result);
		opening.onerror = () => reject(opening.error || new Error('Could not open browser key storage.'));
	});
}

async function storedKey(mode, action, value) {
	const database = await openKeyStore();
	return new Promise((resolve, reject) => {
		const transaction = database.transaction('keys', mode);
		const store = transaction.objectStore('keys');
		const id = `account-signing-key:${currentAccount.username.toLowerCase()}`;
		const request = action === 'get' ? store.get(id) : store.put(value, id);
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error || new Error('Could not access browser key storage.'));
		transaction.oncomplete = () => database.close();
		transaction.onerror = () => { database.close(); reject(transaction.error); };
	});
}

function toBase64(buffer) {
	return btoa(String.fromCharCode(...new Uint8Array(buffer)));
}

function fromBase64(value) {
	return Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
}

function signaturePayload(record) {
	return JSON.stringify({ format: record.format, algorithm: record.algorithm, signer: record.signer, signedAt: record.signedAt, message: record.message });
}

async function prepareSigningKey() {
	const status = byId('signatureKeyStatus');
	signingKey = null;
	byId('signMessageButton').disabled = true;
	try {
		if (!crypto.subtle || !indexedDB) throw new Error('Secure browser signing requires a modern browser over HTTPS or localhost.');
		signingKey = await storedKey('readonly', 'get');
		const { keys } = await request('signature-keys', 'GET');
		const registered = keys[currentAccount.username] || Object.entries(keys).find(([name]) => name.toLowerCase() === currentAccount.username.toLowerCase())?.[1];
		if (registered && !signingKey) throw new Error('This account has a signing key in another browser. Browser storage cannot recover its private key.');
		if (!signingKey) {
			const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
			const exported = await crypto.subtle.exportKey('pkcs8', pair.privateKey);
			const privateKey = await crypto.subtle.importKey('pkcs8', exported, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
			signingKey = { privateKey, publicKey: toBase64(await crypto.subtle.exportKey('spki', pair.publicKey)) };
			new Uint8Array(exported).fill(0);
			await storedKey('readwrite', 'put', signingKey);
		}
		if (registered && registered !== signingKey.publicKey) throw new Error('The local signing key does not match the key registered to this account.');
		if (!registered) await request('register-signature-key', 'POST', { publicKey: signingKey.publicKey });
		status.textContent = 'Signing key ready in this browser';
		byId('signingMetric').textContent = 'Ready';
		byId('userSigningMetric').textContent = 'Ready';
		byId('signMessageButton').disabled = false;
	} catch (error) {
		status.textContent = error.message;
		byId('signingMetric').textContent = 'Unavailable';
		byId('userSigningMetric').textContent = 'Unavailable';
	}
}

async function loadAccount() {
	try {
		const result = await request('account', 'GET');
		currentAccount = result.user;
		byId('accountEmail').value = result.email || '';
		setTwoFactorState(result.twoFactorEnabled, result.recoveryCodesRemaining);
		setWorkspaceSecurityGate(!result.twoFactorEnabled);
	} catch (error) {
		showMessage('accountMessage', error.message);
	}
}

function renderAdminMemberMetrics(users) {
	const members = users.filter((user) => user.role === 'viewer');
	const sevenDaysAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
	const timestamp = (value) => {
		const text = String(value || '');
		const normalized = /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(text) ? `${text.replace(' ', 'T')}Z` : text;
		const parsed = Date.parse(normalized);
		return Number.isFinite(parsed) ? parsed : 0;
	};
	const groups = [
		{ name: 'viewer', matches: (type) => !['singer', 'instrumentalist', 'seller'].includes(type) },
		{ name: 'artist', matches: (type) => ['singer', 'instrumentalist'].includes(type) },
		{ name: 'seller', matches: (type) => type === 'seller' }
	];
	for (const group of groups) {
		const groupMembers = members.filter((user) => group.matches(user.member_type || 'viewer'));
		byId(`${group.name}MemberCount`).textContent = groupMembers.length.toLocaleString();
		byId(`${group.name}MemberTrend`).textContent = `${window.MWLocale?.translate('New in the last 7 days') || 'New in the last 7 days'}: ${groupMembers.filter((user) => timestamp(user.created_at) >= sevenDaysAgo).length.toLocaleString()}`;
	}
	byId('activeMemberCount').textContent = members.filter((user) => timestamp(user.last_sign_in) >= sevenDaysAgo).length.toLocaleString();
}

async function loadUsers() {
	try {
		const result = await request('users', 'GET');
		currentAccount = result.user;
		byId('memberCount').textContent = result.users.length.toLocaleString();
		renderAdminMemberMetrics(result.users);
		renderUsers(result.users);
		showMessage('adminMemberMetricsMessage', '');
	} catch (error) {
		showMessage('directoryMessage', error.message);
		showMessage('adminMemberMetricsMessage', error.message);
	}
}

byId('refreshUsersButton')?.addEventListener('click', async (event) => {
	const button = event.currentTarget;
	button.disabled = true;
	try {
		await Promise.all([loadUsers(), loadAdminActivity()]);
	} finally {
		button.disabled = false;
	}
});

async function loadAdminActivity() {
	try {
		const { activity } = await request('admin-activity', 'GET');
		const rows = byId('activityRows');
		rows.replaceChildren();
		if (!activity.length) {
			const row = document.createElement('tr');
			const cell = document.createElement('td');
			cell.colSpan = 4;
			cell.className = 'empty';
			cell.textContent = 'No sign-in or sign-out activity recorded yet.';
			row.append(cell);
			rows.append(row);
			return;
		}
		for (const event of activity) {
			const row = document.createElement('tr');
			for (const value of [event.full_name || 'Deleted account', event.username, event.event === 'sign_in' ? 'Signed in' : 'Signed out', formatAccountDate(event.occurred_at)]) {
				const cell = document.createElement('td');
				cell.textContent = value || '—';
				row.append(cell);
			}
			rows.append(row);
		}
		showMessage('activityMessage', '');
	} catch (error) { showMessage('activityMessage', error.message); }
}

byId('refreshActivityButton')?.addEventListener('click', () => { void loadAdminActivity(); });

byId('exportUsersButton')?.addEventListener('click', async (event) => {
	const button = event.currentTarget;
	button.disabled = true;
	try {
		const { users } = await request('users', 'GET');
		const cell = (value) => {
			const safe = String(value ?? '').replace(/^[=+\-@\t\r]/, "'$&");
			return `"${safe.replaceAll('"', '""')}"`;
		};
		const rows = [['Name', 'Username', 'Email', 'Country joined from', 'Country code', 'Role', 'Member type', 'Joined', 'Last sign-in', 'Last sign-out'], ...users.map((user) => [user.name, user.username, user.email, user.country || 'Not provided', user.countryCode, roleLabel(user.role), memberTypeLabel(user.member_type), user.created_at, user.last_sign_in, user.last_sign_out])];
		const blob = new Blob([`\uFEFF${rows.map((row) => row.map(cell).join(',')).join('\r\n')}`], { type: 'text/csv;charset=utf-8' });
		const url = URL.createObjectURL(blob);
		const link = document.createElement('a');
		link.href = url;
		link.download = 'musicians-world-account-directory.csv';
		link.click();
		setTimeout(() => URL.revokeObjectURL(url), 1000);
	} catch (error) { showMessage('directoryMessage', error.message); }
	finally { button.disabled = false; }
});

async function loadApprovals() {
	try {
		const result = await request('approvals', 'GET');
		byId('pendingCount').textContent = result.requests.length.toLocaleString();
		byId('requestCount').textContent = `${result.requests.length} pending`;
		renderApprovals(result.requests);
	} catch (error) { showMessage('approvalMessage', error.message); }
}

function renderApprovals(requests) {
	const list = byId('approvalRows');
	list.replaceChildren();
	if (!requests.length) {
		const empty = document.createElement('div');
		empty.className = 'approval-empty';
		empty.textContent = 'You’re all caught up. No accounts are waiting for review.';
		list.append(empty);
		return;
	}
	for (const accessRequest of requests) {
		const item = document.createElement('article');
		item.className = 'approval-item';
		const details = document.createElement('div');
		details.className = 'approval-person';
		const name = document.createElement('strong');
		name.textContent = accessRequest.full_name;
		const meta = document.createElement('span');
		meta.textContent = `${accessRequest.username} · ${accessRequest.email}`;
		const country = document.createElement('small');
		country.className = 'approval-country';
		country.textContent = `Joining from ${accessRequest.country || 'country not provided'}`;
		if (countryFlag(accessRequest.country_code)) country.textContent += ` ${countryFlag(accessRequest.country_code)}`;
		const date = document.createElement('small');
		date.textContent = `Requested ${formatAccountDate(accessRequest.created_at)} · Auto-approval ${formatAccountDate(accessRequest.approval_due_at)}`;
		details.append(name, meta, country, date);
		const actions = document.createElement('div');
		actions.className = 'approval-actions';
		const approve = document.createElement('button');
		approve.type = 'button';
		approve.className = 'review-button approve';
		approve.textContent = 'Approve';
		const decline = document.createElement('button');
		decline.type = 'button';
		decline.className = 'review-button decline';
		decline.textContent = 'Decline';
		approve.addEventListener('click', () => reviewRequest(accessRequest, 'approve', approve, decline));
		decline.addEventListener('click', () => reviewRequest(accessRequest, 'decline', approve, decline));
		actions.append(approve, decline);
		item.append(details, actions);
		list.append(item);
	}
}

async function reviewRequest(accessRequest, decision, approve, decline) {
	if (decision === 'decline' && !confirm(`Decline the access request from ${accessRequest.full_name}?`)) return;
	approve.disabled = true;
	decline.disabled = true;
	try {
		const result = await request('review-user', 'POST', { id: accessRequest.id, decision });
		showMessage('approvalMessage', result.noticeSent ? `${result.message} Email sent.` : `${result.message} Email notification could not be sent.`, true);
		await Promise.all([loadUsers(), loadApprovals()]);
	} catch (error) {
		showMessage('approvalMessage', error.message);
		approve.disabled = false;
		decline.disabled = false;
	}
}

function renderUsers(users) {
	const body = byId('staffRows');
	body.replaceChildren();
	if (!users.length) {
		const row = document.createElement('tr');
		const cell = document.createElement('td');
		cell.colSpan = 8;
		cell.className = 'empty';
		cell.textContent = 'No team members found.';
		row.append(cell);
		body.append(row);
		return;
	}
	for (const user of users) {
		const row = document.createElement('tr');
		const personCell = document.createElement('td');
		personCell.dataset.label = 'Team member';
		const person = document.createElement('div');
		person.className = 'person';
		const avatar = document.createElement('span');
		avatar.className = 'avatar';
		if (user.has_avatar) {
			const image = document.createElement('img');
			image.src = `/api?action=member-avatar&id=${encodeURIComponent(user.id)}`;
			image.alt = '';
			avatar.append(image);
		} else avatar.textContent = avatarIcon(user.member_type === 'instrumentalist' ? 'guitar' : user.member_type === 'seller' ? 'keyboard' : 'microphone');
		const name = document.createElement('span');
		name.textContent = user.name;
		person.append(avatar, name);
		personCell.append(person);
		const usernameCell = document.createElement('td');
		usernameCell.dataset.label = 'Username / email';
		usernameCell.textContent = `${user.username}${user.email ? ` · ${user.email}` : ''}`;
		const countryCell = document.createElement('td');
		countryCell.dataset.label = 'Country joined from';
		countryCell.textContent = `${countryFlag(user.countryCode)} ${user.country || 'Not provided'}`.trim();
		const roleCell = document.createElement('td');
		roleCell.dataset.label = 'Role / type';
		const roleType = `${roleLabel(user.role)} · ${memberTypeLabel(user.member_type)}`;
		if (currentAccount.role === 'admin' && user.id !== currentAccount.id) {
			const roleEditor = document.createElement('div');
			roleEditor.className = 'role-editor';
			const roleSelect = document.createElement('select');
			roleSelect.className = 'role-select';
			roleSelect.setAttribute('aria-label', `Role for ${user.name}`);
			for (const [value, label] of [['viewer', 'Member'], ['staff', 'Staff'], ['admin', 'Admin']]) roleSelect.add(new Option(label, value));
			roleSelect.value = user.role;
			const saveRole = document.createElement('button');
			saveRole.type = 'button';
			saveRole.className = 'review-button';
			saveRole.textContent = 'Save';
			saveRole.addEventListener('click', () => changeUserRole(user, roleSelect.value, saveRole));
			roleEditor.append(roleSelect, saveRole);
			roleCell.append(roleEditor, document.createTextNode(roleType));
		} else roleCell.textContent = roleType;
		const joinedCell = document.createElement('td');
		joinedCell.dataset.label = 'Joined';
		joinedCell.textContent = formatAccountDate(user.created_at);
		const signInCell = document.createElement('td');
		signInCell.dataset.label = 'Last sign-in';
		signInCell.textContent = formatAccountDate(user.last_sign_in);
		const signOutCell = document.createElement('td');
		signOutCell.dataset.label = 'Last sign-out';
		signOutCell.textContent = formatAccountDate(user.last_sign_out);
		const accessCell = document.createElement('td');
		accessCell.dataset.label = 'Access';
		const accessActions = document.createElement('div');
		accessActions.className = 'user-access-actions';
		if (currentAccount.role === 'admin' && user.role === 'viewer') {
			const viewDashboard = document.createElement('button');
			viewDashboard.className = 'review-button';
			viewDashboard.type = 'button';
			viewDashboard.textContent = 'View dashboard';
			viewDashboard.setAttribute('aria-label', `View dashboard for ${user.name}`);
			viewDashboard.addEventListener('click', () => loadMemberDashboard(user, viewDashboard));
			accessActions.append(viewDashboard);
		}
		if (currentAccount.role === 'admin' && user.id !== currentAccount.id) {
			const remove = document.createElement('button');
			remove.className = 'remove-button';
			remove.type = 'button';
			remove.textContent = 'Delete account';
			remove.setAttribute('aria-label', `Delete ${user.name}`);
			remove.addEventListener('click', () => deleteAccount(user));
			accessActions.append(remove);
		}
		if (accessActions.childElementCount) {
			accessCell.append(accessActions);
		} else {
			const viewOnly = document.createElement('span');
			viewOnly.className = 'view-only';
			viewOnly.textContent = 'VIEW ONLY';
			accessCell.append(viewOnly);
		}
		row.append(personCell, usernameCell, countryCell, roleCell, joinedCell, signInCell, signOutCell, accessCell);
		body.append(row);
	}
}

async function loadMemberDashboard(user, button) {
	const dialog = byId('memberDashboardDialog');
	const content = byId('memberDashboardPreviewContent');
	if (!dialog || !content) return;
	byId('memberDashboardTitle').textContent = user.name;
	content.replaceChildren();
	showMessage('memberDashboardPreviewMessage', 'Loading member dashboard…');
	dialog.showModal();
	button.disabled = true;
	try {
		const { dashboard } = await request('admin-member-dashboard', 'GET', { id: user.id });
		renderMemberDashboardPreview(dashboard);
		showMessage('memberDashboardPreviewMessage', '');
	} catch (error) {
		showMessage('memberDashboardPreviewMessage', error.message);
	} finally {
		button.disabled = false;
	}
}

function renderMemberDashboardPreview(dashboard) {
	const content = byId('memberDashboardPreviewContent');
	const profile = document.createElement('section');
	profile.className = 'member-dashboard-profile';
	addText(profile, 'p', 'member-dashboard-meta', `@${dashboard.username} · ${memberTypeLabel(dashboard.memberType)}`);
	if (dashboard.bio) addText(profile, 'p', 'member-dashboard-bio', dashboard.bio);
	const details = document.createElement('dl');
	details.className = 'member-dashboard-details';
	const country = `${countryFlag(dashboard.countryCode)} ${dashboard.location ? `${dashboard.location}${dashboard.country ? `, ${dashboard.country}` : ''}` : dashboard.country || ''}`.trim();
	const detailRows = [
		['Country / location', country],
		['Joined', formatAccountDate(dashboard.joinedAt)],
		['Last sign-in', formatAccountDate(dashboard.lastSignIn)],
		['Instruments', dashboard.instruments],
		['Genres', dashboard.genres]
	].filter(([, value]) => value);
	for (const [label, value] of detailRows) {
		const term = document.createElement('dt');
		term.textContent = label;
		const description = document.createElement('dd');
		description.textContent = value;
		details.append(term, description);
	}
	profile.append(details);
	const stats = document.createElement('div');
	stats.className = 'dashboard-stats member-dashboard-preview-stats';
	const statItems = [
		['Posts shared', dashboard.counts.posts],
		['Tracks shared', dashboard.counts.tracks],
		['Gigs posted', dashboard.counts.gigs],
		['Community messages', dashboard.counts.messages],
		['Marketplace listings', dashboard.counts.listings]
	];
	for (const [label, value] of statItems) {
		const card = document.createElement('article');
		card.className = 'stat-card';
		addText(card, 'span', 'stat-label', label);
		addText(card, 'strong', '', Number(value).toLocaleString());
		stats.append(card);
	}
	content.replaceChildren(profile, stats);
}

byId('closeMemberDashboardButton')?.addEventListener('click', () => byId('memberDashboardDialog')?.close());

async function changeUserRole(user, role, button) {
	if (role === user.role) return;
	if (!confirm(`Change ${user.name}'s role from ${roleLabel(user.role)} to ${roleLabel(role)}?`)) return;
	button.disabled = true;
	try {
		const result = await request('change-user-role', 'POST', { id: user.id, role });
		showMessage('directoryMessage', result.message, true);
		await loadUsers();
	} catch (error) { showMessage('directoryMessage', error.message); }
	finally { button.disabled = false; }
}

async function deleteAccount(user) {
	if (!confirm(`Delete ${user.role} account ${user.name}? It will be moved to the deleted-accounts archive and can be restored by an admin.`)) return;
	try {
		const result = await request('delete-account', 'POST', { id: user.id });
		showMessage('directoryMessage', result.message, true);
		await loadUsers();
		await loadDeletedUsers();
	} catch (error) { showMessage('directoryMessage', error.message); }
}

byId('togglePassword')?.addEventListener('click', (event) => {
	const input = byId('password');
	const show = input.type === 'password';
	input.type = show ? 'text' : 'password';
	event.currentTarget.textContent = show ? 'Hide' : 'Show';
	event.currentTarget.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
});

byId('setupForm')?.addEventListener('submit', async (event) => {
	event.preventDefault();
	const worldTab = openPendingWorldTab();
	try {
		const result = await request('setup', 'POST', formValues(event.currentTarget));
		csrfToken = result.csrfToken;
		openWorkspace(result.user);
		openWorldTab(worldTab);
	} catch (error) { if (worldTab && !worldTab.closed) worldTab.close(); showMessage('setupMessage', error.message); }
});

byId('loginForm')?.addEventListener('submit', async (event) => {
	event.preventDefault();
	const worldTab = openPendingWorldTab();
	showMessage('loginMessage', '');
	const form = event.currentTarget;
	const button = form.querySelector('[type="submit"]');
	const originalText = button.innerHTML;
	const values = formValues(form);
	button.disabled = true;
	button.textContent = 'Checking securely…';
	try {
		const result = await request('login', 'POST', values);
		if (result.requiresTwoFactor) {
			if (worldTab && !worldTab.closed) worldTab.close();
			byId('loginOtpField').hidden = false;
			byId('loginTotpCode').required = true;
			byId('loginTotpCode').focus();
			showMessage('loginMessage', result.message, true);
			return;
		}
		csrfToken = result.csrfToken;
		byId('loginOtpField').hidden = true;
		byId('loginTotpCode').value = '';
		void savePassword(values, 'savePassword');
		openWorkspace(result.user);
		openWorldTab(worldTab);
	} catch (error) { if (worldTab && !worldTab.closed) worldTab.close(); showMessage('loginMessage', error.message); }
	finally { button.disabled = false; button.innerHTML = originalText; }
});

for (const id of ['username', 'password']) {
	byId(id)?.addEventListener('input', () => {
		byId('loginOtpField').hidden = true;
		byId('loginTotpCode').required = false;
		byId('loginTotpCode').value = '';
		showMessage('loginMessage', '');
	});
}

byId('signupForm')?.addEventListener('submit', async (event) => {
	event.preventDefault();
	const form = event.currentTarget;
	if (byId('signupDetailsStep')?.hidden) {
		const email = byId('signupEmail');
		if (!email?.reportValidity()) return;
		revealSignupDetails();
		return;
	}
	if (!form.reportValidity()) return;
	const values = formValues(form);
	try {
		const result = await request('signup', 'POST', values);
		form.reset();
		setStep('login');
		let message = result.emailSent
			? `${result.message} A confirmation email is on its way.`
			: `${result.message} Email could not be sent; contact the administrator if you need an update.`;
		if (!result.adminNotified) message += ' The request remains visible in the administrator dashboard.';
		showMessage('loginMessage', message, true);
	} catch (error) { showMessage('signupMessage', error.message); }
});

document.querySelectorAll('[data-auth-mode]').forEach((button) => {
	button.addEventListener('click', () => {
		const mode = button.dataset.authMode;
		if (mode !== 'login' && mode !== 'signup') return;
		showMessage(mode === 'signup' ? 'signupMessage' : 'loginMessage', '');
		setStep(mode);
		byId(mode === 'signup' ? 'signupEmail' : 'username').focus();
	});
});
byId('cancelSignupButton')?.addEventListener('click', () => {
	setStep('login');
	byId('username').focus();
});

byId('showRecoveryButton')?.addEventListener('click', () => {
	byId('recoveryRequestForm').reset();
	byId('recoveryVerifyForm').reset();
	byId('recoveryRequestForm').hidden = false;
	byId('recoveryVerifyForm').hidden = true;
	byId('recoveryRequestIdentity').value = byId('username').value.trim();
	showMessage('recoveryRequestMessage', '');
	showMessage('recoveryVerifyMessage', '');
	setStep('recovery');
	byId('recoveryRequestIdentity').focus();
});

byId('recoveryRequestForm')?.addEventListener('submit', async (event) => {
	event.preventDefault();
	const form = event.currentTarget;
	const button = form.querySelector('[type="submit"]');
	const identity = byId('recoveryRequestIdentity').value.trim();
	button.disabled = true;
	showMessage('recoveryRequestMessage', '');
	try {
		const result = await request('request-recovery-code', 'POST', { identity });
		byId('recoveryIdentity').value = identity;
		form.hidden = true;
		byId('recoveryVerifyForm').hidden = false;
		showMessage('recoveryVerifyMessage', result.message, true);
		byId('recoveryCode').focus();
		startRecoveryResendCooldown();
	} catch (error) {
		showMessage('recoveryRequestMessage', error.message);
	} finally {
		button.disabled = false;
	}
});

byId('recoveryVerifyForm')?.addEventListener('submit', async (event) => {
	event.preventDefault();
	const values = formValues(event.currentTarget);
	if (values.newPassword !== values.confirmPassword) {
		showMessage('recoveryVerifyMessage', 'The new passwords do not match.');
		return;
	}
	const button = event.currentTarget.querySelector('[type="submit"]');
	button.disabled = true;
	try {
		const result = await request('recover-password', 'POST', values);
		const identity = values.identity;
		event.currentTarget.reset();
		byId('recoveryRequestForm').reset();
		byId('recoveryRequestForm').hidden = false;
		byId('recoveryVerifyForm').hidden = true;
		clearRecoveryResendCooldown();
		setStep('login');
		byId('username').value = identity;
		showMessage('loginMessage', result.message, true);
		byId('password').focus();
	} catch (error) {
		showMessage('recoveryVerifyMessage', error.message);
	} finally {
		button.disabled = false;
	}
});

byId('resendRecoveryButton')?.addEventListener('click', async (event) => {
	const button = event.currentTarget;
	button.disabled = true;
	try {
		const result = await request('request-recovery-code', 'POST', { identity: byId('recoveryIdentity').value });
		showMessage('recoveryVerifyMessage', result.message, true);
		startRecoveryResendCooldown();
	} catch (error) {
		button.disabled = false;
		showMessage('recoveryVerifyMessage', error.message);
	}
});

byId('cancelRecoveryButton')?.addEventListener('click', () => {
	byId('recoveryRequestForm').reset();
	byId('recoveryVerifyForm').reset();
	byId('recoveryRequestForm').hidden = false;
	byId('recoveryVerifyForm').hidden = true;
	setStep('login');
});

byId('emailSettingsForm')?.addEventListener('submit', async (event) => {
	event.preventDefault();
	try {
		const result = await request('update-email', 'POST', { email: byId('accountEmail').value.trim() });
		showMessage('accountMessage', result.message, true);
	} catch (error) { showMessage('accountMessage', error.message); }
});

byId('passwordSettingsForm')?.addEventListener('submit', async (event) => {
	event.preventDefault();
	const form = event.currentTarget;
	const values = formValues(form);
	if (values.newPassword !== values.confirmPassword) {
		showMessage('passwordSettingsMessage', 'The new passwords do not match.');
		return;
	}
	try {
		const result = await request('change-password', 'POST', values);
		form.reset();
		showMessage('passwordSettingsMessage', result.message, true);
	} catch (error) { showMessage('passwordSettingsMessage', error.message); }
});

function setTwoFactorState(enabled, recoveryCount) {
	const on = Boolean(enabled);
	byId('twoFactorStatus').textContent = on ? 'Enabled' : 'Not enabled';
	byId('twoFactorStatus').classList.toggle('enabled', on);
	byId('twoFactorOff').hidden = on;
	byId('twoFactorOn').hidden = !on;
	byId('twoFactorSetup').hidden = true;
	byId('twoFactorRequiredNotice').hidden = on;
	if (byId('twoFactorRecoveryCount')) {
		byId('twoFactorRecoveryCount').textContent = recoveryCount === 0
			? 'No unused recovery codes are available. Create a set and save it somewhere private.'
			: Number.isInteger(recoveryCount) ? `${recoveryCount} unused recovery ${recoveryCount === 1 ? 'code' : 'codes'} remain.`
				: '';
	}
}

function showRecoveryCodes(codes, requireAcknowledgement = false) {
	const list = byId('recoveryCodesList');
	list.replaceChildren(...codes.map((code) => {
		const item = document.createElement('li');
		item.textContent = code;
		return item;
	}));
	recoveryCodeAcknowledgementPending = requireAcknowledgement;
	byId('acknowledgeRecoveryCodesButton').textContent = requireAcknowledgement ? 'I’ve saved my codes' : 'Done';
	byId('recoveryCodesPanel').hidden = false;
	setWorkspaceSecurityGate(!currentAccount?.twoFactorEnabled);
}

byId('beginTwoFactorButton')?.addEventListener('click', async (event) => {
	const button = event.currentTarget;
	button.disabled = true;
	try {
		const result = await request('begin-two-factor', 'POST', {});
		byId('twoFactorSecret').textContent = result.secret;
		byId('twoFactorLink').href = result.otpauthUrl;
		byId('twoFactorSetup').hidden = false;
		byId('twoFactorStatus').textContent = 'Setup in progress';
		showMessage('twoFactorMessage', result.message, true);
		byId('enableTwoFactorCode').focus();
	} catch (error) { showMessage('twoFactorMessage', error.message); }
	finally { button.disabled = false; }
});

byId('enableTwoFactorForm')?.addEventListener('submit', async (event) => {
	event.preventDefault();
	const form = event.currentTarget;
	try {
		const result = await request('enable-two-factor', 'POST', formValues(form));
		currentAccount = { ...currentAccount, twoFactorEnabled: true };
		setTwoFactorState(true, result.recoveryCodes.length);
		form.reset();
		showMessage('twoFactorMessage', result.message, true);
		showRecoveryCodes(result.recoveryCodes, true);
	} catch (error) { showMessage('twoFactorMessage', error.message); }
});

byId('regenerateRecoveryCodesForm')?.addEventListener('submit', async (event) => {
	event.preventDefault();
	const form = event.currentTarget;
	try {
		const result = await request('regenerate-two-factor-recovery-codes', 'POST', formValues(form));
		form.reset();
		setTwoFactorState(true, result.recoveryCodes.length);
		showMessage('twoFactorMessage', result.message, true);
		showRecoveryCodes(result.recoveryCodes);
	} catch (error) { showMessage('twoFactorMessage', error.message); }
});

byId('downloadRecoveryCodesButton')?.addEventListener('click', () => {
	const codes = Array.from(byId('recoveryCodesList').querySelectorAll('li'), (item) => item.textContent);
	if (!codes.length) return;
	const blob = new Blob([`Musicians World one-time recovery codes\n\n${codes.join('\n')}\n\nKeep these codes private. Each code works once.\n`], { type: 'text/plain;charset=utf-8' });
	const url = URL.createObjectURL(blob);
	const link = document.createElement('a');
	link.href = url;
	link.download = 'musicians-world-recovery-codes.txt';
	link.click();
	URL.revokeObjectURL(url);
});

byId('acknowledgeRecoveryCodesButton')?.addEventListener('click', () => {
	byId('recoveryCodesPanel').hidden = true;
	if (recoveryCodeAcknowledgementPending) location.reload();
});

byId('staffForm')?.addEventListener('submit', async (event) => {
	event.preventDefault();
	const form = event.currentTarget instanceof HTMLFormElement ? event.currentTarget : byId('staffForm');
	try {
		const result = await request('create-user', 'POST', formValues(form));
		showMessage('staffMessage', result.message, true);
		if (form && typeof form.reset === 'function') form.reset();
		await loadUsers();
	} catch (error) { showMessage('staffMessage', error.message); }
});

byId('logoutButton')?.addEventListener('click', async () => {
	try {
		await request('logout', 'POST');
		currentAccount = null;
		signingKey = null;
		window.clearInterval(window.adminPresenceTimer);
		window.adminPresenceTimer = null;
		byId('adminCurrentTime')?.replaceChildren();
		await loadState();
	} catch (error) { showMessage('directoryMessage', error.message); }
});

byId('signMessageButton')?.addEventListener('click', async () => {
	const message = byId('signatureMessage').value.trim();
	if (!message || !signingKey || !currentAccount) {
		showMessage('signatureMessageStatus', 'Enter a statement before signing.');
		return;
	}
	const button = byId('signMessageButton');
	button.disabled = true;
	try {
		const record = { format: 'northstar-ecdsa-v1', algorithm: 'ECDSA-P256-SHA256', signer: currentAccount.username, signedAt: new Date().toISOString(), message, publicKey: signingKey.publicKey };
		record.signature = toBase64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, signingKey.privateKey, new TextEncoder().encode(signaturePayload(record))));
		byId('signatureRecord').value = JSON.stringify(record, null, 2);
		byId('signatureResult').hidden = false;
		showMessage('signatureMessageStatus', 'Statement signed. Download the record to share it.', true);
	} catch (error) { showMessage('signatureMessageStatus', `Could not sign this statement: ${error.message}`); }
	finally { button.disabled = false; }
});

byId('downloadSignatureButton')?.addEventListener('click', () => {
	const record = byId('signatureRecord').value;
	if (!record) return;
	const fileUrl = URL.createObjectURL(new Blob([record], { type: 'application/json' }));
	const link = document.createElement('a');
	link.href = fileUrl;
	link.download = 'northstar-signed-record.json';
	link.click();
	URL.revokeObjectURL(fileUrl);
});

byId('verifySignatureButton')?.addEventListener('click', async () => {
	const file = byId('signatureFile').files[0];
	const status = byId('signatureVerifyStatus');
	status.textContent = '';
	if (!file) { status.textContent = 'Choose a signed JSON record first.'; return; }
	if (file.size > 100000) { status.textContent = 'That file is too large to verify.'; return; }
	try {
		const record = JSON.parse(await file.text());
		if (record.format !== 'northstar-ecdsa-v1' || record.algorithm !== 'ECDSA-P256-SHA256' || typeof record.signer !== 'string' || typeof record.signedAt !== 'string' || typeof record.message !== 'string' || typeof record.publicKey !== 'string' || typeof record.signature !== 'string') throw new Error('This is not a supported signed record.');
		const { keys } = await request('signature-keys', 'GET');
		const registered = keys[record.signer] || Object.entries(keys).find(([name]) => name.toLowerCase() === record.signer.toLowerCase())?.[1];
		if (!registered || registered !== record.publicKey) throw new Error('The signer key is not registered to that account, or the record contains a different key.');
		const publicKey = await crypto.subtle.importKey('spki', fromBase64(registered), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
		const valid = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, publicKey, fromBase64(record.signature), new TextEncoder().encode(signaturePayload(record)));
		status.textContent = valid ? `Signature is valid for this statement. Claimed signer: ${record.signer}.` : 'Signature is invalid or the statement changed.';
		status.classList.toggle('success', valid);
	} catch (error) {
		status.textContent = error instanceof SyntaxError ? 'The selected file is not valid JSON.' : (error.message || 'Could not verify this record.');
		status.classList.remove('success');
	}
});

async function loadDeletedUsers() {
	try {
		const result = await request('deleted-users', 'GET');
		renderDeletedUsers(result.deletedUsers);
	} catch (error) {
		showMessage('deletedMessage', error.message);
	}
}

async function restoreDeletedAccount(record) {
	if (!confirm(`Restore ${record.full_name} (${record.username}) back to the active directory?`)) return;
	try {
		const result = await request('restore-account', 'POST', { id: record.id });
		showMessage('deletedMessage', result.message, result.passwordRestored);
		await loadDeletedUsers();
		await loadUsers();
	} catch (error) {
		showMessage('deletedMessage', error.message);
	}
}

function renderDeletedUsers(deletedUsers) {
	const body = byId('deletedRows');
	const countEl = byId('deletedCount');
	body.replaceChildren();
	countEl.textContent = `${deletedUsers.length} record${deletedUsers.length !== 1 ? 's' : ''}`;
	if (!deletedUsers.length) {
		const row = document.createElement('tr');
		const cell = document.createElement('td');
		cell.colSpan = 7;
		cell.className = 'empty';
		cell.textContent = 'No deleted accounts on record.';
		row.append(cell);
		body.append(row);
		return;
	}
	for (const du of deletedUsers) {
		const row = document.createElement('tr');
		const nameCell = document.createElement('td');
		nameCell.dataset.label = 'Name';
		const person = document.createElement('div');
		person.className = 'person';
		const avatar = document.createElement('span');
		avatar.className = 'avatar';
		avatar.textContent = (du.full_name || '').split(/\s+/).map((p) => p[0]).join('').slice(0, 2).toUpperCase() || '—';
		const nameSpan = document.createElement('span');
		nameSpan.textContent = du.full_name || 'Unknown';
		person.append(avatar, nameSpan);
		nameCell.append(person);
		const usernameCell = document.createElement('td');
		usernameCell.dataset.label = 'Username';
		usernameCell.textContent = du.username || '—';
		const countryCell = document.createElement('td');
		countryCell.dataset.label = 'Country joined from';
		countryCell.textContent = du.country || 'Not provided';
		const roleCell = document.createElement('td');
		roleCell.dataset.label = 'Role';
		roleCell.textContent = du.role || '—';
		const deletedAtCell = document.createElement('td');
		deletedAtCell.dataset.label = 'Deleted';
		deletedAtCell.textContent = du.deleted_at ? new Date(`${du.deleted_at.replace(' ', 'T')}Z`).toLocaleDateString() : '—';
		const deletedByCell = document.createElement('td');
		deletedByCell.dataset.label = 'Deleted by';
		const badge = document.createElement('span');
		badge.className = 'view-only';
		badge.textContent = du.deleted_by_username || '—';
		deletedByCell.append(badge);
		const actionCell = document.createElement('td');
		actionCell.dataset.label = 'Restore';
		const restore = document.createElement('button');
		restore.type = 'button';
		restore.className = 'review-button approve';
		restore.textContent = 'Restore';
		restore.addEventListener('click', () => restoreDeletedAccount(du));
		actionCell.append(restore);
		row.append(nameCell, usernameCell, countryCell, roleCell, deletedAtCell, deletedByCell, actionCell);
		body.append(row);
	}
}

async function loadBackups() {
	try {
		const result = await request('list-backups', 'GET');
		renderBackups(result.backups || [], result.remote, result.provider);
	} catch (error) {
		showMessage('backupMessage', error.message);
	}
}

function renderBackups(backups, remote, provider) {
	const body = byId('backupRows');
	body.replaceChildren();
	const manualBackupButton = byId('manualBackupButton');
	const localBackupNote = byId('localBackupNote');
	const remoteBackupNote = byId('remoteBackupNote');
	const providerName = byId('remoteBackupProviderName');
	const providerLink = byId('backupProviderLink');
	if (manualBackupButton) manualBackupButton.hidden = Boolean(remote);
	if (localBackupNote) localBackupNote.hidden = Boolean(remote);
	if (remoteBackupNote) remoteBackupNote.hidden = !remote;
	if (providerName) providerName.textContent = provider === 'supabase' ? 'Supabase' : 'your remote database provider';
	if (providerLink) providerLink.hidden = provider !== 'supabase';
	if (remote) {
		const row = document.createElement('tr');
		const cell = document.createElement('td');
		cell.colSpan = 4; cell.className = 'empty';
		cell.textContent = 'Using a remote database — backups are managed by your database provider.';
		row.append(cell); body.append(row);
		return;
	}
	if (!backups.length) {
		const row = document.createElement('tr');
		const cell = document.createElement('td');
		cell.colSpan = 4; cell.className = 'empty';
		cell.textContent = 'No backups found. Click "Back up now" to create one.';
		row.append(cell); body.append(row);
		return;
	}
	for (const b of backups) {
		const row = document.createElement('tr');
		const dateCell = document.createElement('td');
		dateCell.dataset.label = 'Date'; dateCell.textContent = b.date;
		const fileCell = document.createElement('td');
		fileCell.dataset.label = 'File'; fileCell.textContent = b.filename;
		fileCell.style.fontFamily = 'var(--mono)'; fileCell.style.fontSize = '10px';
		const sizeCell = document.createElement('td');
		sizeCell.dataset.label = 'Size';
		sizeCell.textContent = b.sizeBytes > 1024 ? `${Math.round(b.sizeBytes / 1024)} KB` : `${b.sizeBytes} B`;
		const actionCell = document.createElement('td');
		actionCell.dataset.label = 'Restore pepper key';
		const btn = document.createElement('button');
		btn.type = 'button'; btn.className = 'review-button';
		btn.textContent = 'Restore pepper';
		btn.addEventListener('click', () => restoreConfig(b.filename, btn));
		actionCell.append(btn);
		row.append(dateCell, fileCell, sizeCell, actionCell);
		body.append(row);
	}
}

byId('manualBackupButton')?.addEventListener('click', async () => {
	const btn = byId('manualBackupButton');
	btn.disabled = true;
	btn.textContent = 'Backing up…';
	showMessage('backupMessage', '');
	try {
		const result = await request('manual-backup', 'POST');
		showMessage('backupMessage', result.message, true);
		renderBackups(result.backups || []);
	} catch (error) {
		showMessage('backupMessage', error.message);
	} finally {
		btn.disabled = false;
		btn.textContent = 'Back up now';
	}
});

async function restoreConfig(filename, btn) {
	if (!confirm(`Restore the security pepper from backup "${filename}"?\n\nThis changes security configuration only — NO user data will be changed. You must restart the server after restoring.`)) return;
	btn.disabled = true;
	btn.textContent = 'Restoring…';
	showMessage('backupMessage', '');
	try {
		const result = await request('restore-config', 'POST', { filename });
		showMessage('backupMessage', result.message, true);
	} catch (error) {
		showMessage('backupMessage', error.message);
	} finally {
		btn.disabled = false;
		btn.textContent = 'Restore pepper';
	}
}

async function loadState() {
	if (location.protocol === 'file:') {
		setSplashPhase('error');
		if (loginView) {
			setStep('login');
			showMessage('loginMessage', 'Serve this page with the Node.js app at http://127.0.0.1:8001 instead of opening the HTML file.');
		} else location.replace('/');
		return;
	}
	try {
		const state = await request('state', 'GET');
		csrfToken = state.csrfToken;
		googleSignInNonce = state.googleNonce;
		initializeCountryOptions(state.countries);
		const recoveryButton = byId('recoveryCodeRequestButton');
		if (recoveryButton) recoveryButton.disabled = !state.emailRecoveryAvailable;
		const recoverySetupNote = byId('recoverySetupNote');
		if (recoverySetupNote) recoverySetupNote.hidden = Boolean(state.emailRecoveryAvailable);
		initializeGoogleSignIn(state.googleClientId);
		initialSetupRequired = Boolean(state.setupRequired);
		if (state.user && loginView) {
			currentAccount = state.user;
			const requestedStep = new URLSearchParams(location.search).get('signup') === '1' ? 'signup' : 'login';
			setStep(initialSetupRequired ? 'setup' : requestedStep);
		} else if (state.user) {
			openWorkspace(state.user);
		} else if (loginView) {
			const requestedStep = new URLSearchParams(location.search).get('signup') === '1' ? 'signup' : 'login';
			setStep(initialSetupRequired ? 'setup' : requestedStep);
		} else location.replace(signInUrl());
		setSplashPhase('ready');
	} catch (error) {
		setSplashPhase('error');
		if (loginView) {
			setStep('login');
			showMessage('loginMessage', error.message);
		} else location.replace(signInUrl());
	}
}

void loadState();
