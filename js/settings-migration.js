(function () {
	'use strict';

	function compareVersions(a, b) {
		const partsA = a.split('.').map(Number);
		const partsB = b.split('.').map(Number);
		for (let i = 0; i < Math.max(partsA.length, partsB.length); i++) {
			const segA = partsA[i] || 0;
			const segB = partsB[i] || 0;
			if (segA !== segB) return segA > segB ? 1 : -1;
		}
		return 0;
	}

	function deepEqual(a, b) {
		if (a === b) return true;
		if (typeof a !== 'object' || a === null || typeof b !== 'object' || b === null) return false;
		if (Array.isArray(a) !== Array.isArray(b)) return false;
		const keys = Object.keys(a);
		return keys.length === Object.keys(b).length &&
			keys.every(key => Object.hasOwn(b, key) && deepEqual(a[key], b[key]));
	}

	const LEGACY_DEFAULT_GESTURES = {
		'←': 'back', '→': 'forward', '↑': 'scrollUp', '↓': 'scrollDown',
		'↓→': 'closeTab', '←↑': 'restoreTab', '→↑': 'newTab', '→↓': 'refresh',
		'↑←': 'switchLeftTab', '↑→': 'switchRightTab', '↓←': 'stopLoading',
		'←↓': 'closeAllTabs', '↑↓': 'scrollToBottom', '↓↑': 'scrollToTop',
		'←→': 'closeTab', '→←': 'restoreTab',
	};

	function migrateOpenTab(config, dragType) {
		if (config?.action !== 'openTab') return;
		if (dragType === 'image') {
			config.action = 'openImage';
		} else {
			config.action = 'openLink';
			delete config.preferLink;
			delete config.customNamePreferLink;
		}
	}

	const STEPS = [
		{
			name: '1.1 -> 1.2 imageSearch',
			when: (from) => from === null || from.startsWith('1.1'),
			run(s) {
				if (!Array.isArray(s.imageDragGestures)) return;
				for (const g of s.imageDragGestures) {
					if (g.action === 'customSearch') {
						g.action = 'imageSearch';
						g.engine = 'custom';
					}
				}
			},
		},
		{
			name: 'legacy gestures -> mouseGestures',
			run(s) {
				const hasLegacyData = s.customGestures || s.customGestureUrls || s.gestures;
				const alreadyMigrated = s.mouseGestures && Object.keys(s.mouseGestures).length > 0;
				if (alreadyMigrated || !hasLegacyData) return;

				const baseGestures = s.gestures || LEGACY_DEFAULT_GESTURES;
				const customGestures = s.customGestures || {};
				const customGestureUrls = s.customGestureUrls || {};
				const merged = { ...baseGestures, ...customGestures };

				const mouseGestures = {};
				for (const [pattern, action] of Object.entries(merged)) {
					if (action === null) continue;
					const entry = { action };
					if (customGestureUrls[pattern]) entry.customUrl = customGestureUrls[pattern];
					mouseGestures[pattern] = entry;
				}

				s.mouseGestures = mouseGestures;
				delete s.gestures;
				delete s.customGestures;
				delete s.customGestureUrls;
			},
		},
		{
			name: 'cleanup < 2.1',
			when: (from) => from === null || compareVersions(from, '2.1') < 0,
			run(s) {
				delete s.enableAdvancedSettings;
				delete s.scrollAmount;
				delete s.scrollSmoothness;
			},
		},
		{
			name: '<= 2.0.2 enableSuggestedGestures',
			when: (from) => from === null || compareVersions(from, '2.0.2') <= 0,
			run(s) {
				s.enableSuggestedGestures = false;
			},
		},
		{
			name: 'drag chain',
			run(s) {
				const chains = s.actionChains || {};
				let chainsChanged = false;

				const generateChainId = () => {
					let id;
					do {
						id = `chain_${crypto.randomUUID().replace(/-/g, '').slice(0, 10)}`;
					} while (Object.hasOwn(chains, id));
					return id;
				};

				const migrateDragArray = (gestures, dragType) => {
					if (!Array.isArray(gestures)) return gestures;
					const order = [];
					const groups = new Map();
					for (const g of gestures) {
						const dir = g.direction || '→';
						if (!groups.has(dir)) {
							order.push(dir);
							groups.set(dir, []);
						}
						groups.get(dir).push(g);
					}

					let dragChanged = false;
					const result = [];
					for (const dir of order) {
						const itemsForDir = groups.get(dir);
						if (itemsForDir.length === 1) {
							result.push(itemsForDir[0]);
							continue;
						}
						dragChanged = true;
						const steps = [];
						for (const item of itemsForDir) {
							const { direction, ...rest } = item;
							if (!rest.action || rest.action === 'none' || rest.action === 'actionChain') continue;
							steps.push(rest);
						}
						if (steps.length === 0) {
							result.push({ direction: dir, action: 'none' });
						} else if (steps.length === 1) {
							result.push({ direction: dir, ...steps[0] });
						} else {
							const id = generateChainId();
							chains[id] = {
								name: '',
								type: dragType,
								stopOnSuccess: false,
								steps,
							};
							chainsChanged = true;
							result.push({ direction: dir, action: 'actionChain', chainId: id });
						}
					}
					return dragChanged ? result : gestures;
				};

				for (const [key, dragType] of [['textDragGestures', 'text'], ['linkDragGestures', 'link'], ['imageDragGestures', 'image']]) {
					const migrated = migrateDragArray(s[key], dragType);
					if (migrated !== s[key]) s[key] = migrated;
				}
				if (chainsChanged) s.actionChains = chains;
			},
		},
		{
			name: 'openTab → openLink/openImage',
			run(s) {
				for (const [key, dragType] of [['linkDragGestures', 'link'], ['imageDragGestures', 'image']]) {
					if (!Array.isArray(s[key])) continue;
					for (const g of s[key]) migrateOpenTab(g, dragType);
				}

				if (s.actionChains) {
					for (const chain of Object.values(s.actionChains)) {
						if (!chain.steps) continue;
						for (const step of chain.steps) migrateOpenTab(step, chain.type);
					}
				}
			},
		},
		{
			name: 'openTab → openLink/openImage in custom menus',
			run(s) {
				if (!s.customMenus) return;
				for (const menu of Object.values(s.customMenus)) {
					if (!Array.isArray(menu?.items)) continue;
					for (const item of menu.items) migrateOpenTab(item, menu.type);
				}
			},
		},
		{
			name: 'copyUrl → copyTitleAndUrl',
			run(s) {
				const migrateCopyUrl = (config) => {
					if (config.action === 'copyUrl' && config.includeTitle) {
						config.action = 'copyTitleAndUrl';
						delete config.includeTitle;
					}
				};

				for (const key of ['mouseGestures', 'wheelGestures', 'specialGestures']) {
					if (!s[key]) continue;
					for (const config of Object.values(s[key])) migrateCopyUrl(config);
				}

				if (s.actionChains) {
					for (const chain of Object.values(s.actionChains)) {
						if (!chain.steps) continue;
						for (const step of chain.steps) migrateCopyUrl(step);
					}
				}
			},
		},
	];

	function diffSettings(before, after) {
		const updates = {};
		for (const [key, value] of Object.entries(after)) {
			if (!deepEqual(value, before[key])) updates[key] = value;
		}
		const removals = Object.keys(before).filter(key => !(key in after));
		return { updates, removals };
	}

	function migrationSteps(fromVersion) {
		const from = typeof fromVersion === 'string' && /^\d+(\.\d+)*$/.test(fromVersion) ? fromVersion : null;
		return STEPS
			.filter(step => !step.when || step.when(from))
			.map(step => ({
				name: step.name,
				apply(settings) {
					const draft = structuredClone(settings);
					step.run(draft);
					return { settings: draft, ...diffSettings(settings, draft) };
				},
			}));
	}

	function migrateSettings(settings, fromVersion) {
		let current = structuredClone(settings);
		for (const step of migrationSteps(fromVersion)) {
			try {
				current = step.apply(current).settings;
			} catch (e) {
				console.error(`Migration (${step.name}) failed:`, e);
			}
		}
		return { settings: current, ...diffSettings(settings, current) };
	}

	globalThis.SettingsMigration = { migrationSteps, migrateSettings };
})();