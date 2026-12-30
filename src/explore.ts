// Explore's featured covers have no permalink or player until hover. Read the
// local React item in the page world, without exposing extension APIs here.
document.addEventListener('ttdb:explore-request', (event: CustomEvent) => {
	const card = event.target;
	if (!(card instanceof Element) || !card.matches('[data-e2e^="explore-hero-card-"]')) return;

	const keys = Object.keys(card);
	const fiberKey = keys.find(key => key.startsWith('__reactFiber$'));
	if (!fiberKey) return;
	let fiber = card[fiberKey];
	// React may keep the first fiber on a reused DOM node after a render.
	const propsKey = keys.find(key => key.startsWith('__reactProps$'));
	if (propsKey && fiber?.alternate && fiber.alternate.memoizedProps === card[propsKey]) fiber = fiber.alternate;

	for (let depth = 0; fiber && depth < 6; depth++, fiber = fiber.return) {
		const post = fiber.memoizedProps?.item;
		if (!post) continue;
		if (!post.video || post.imagePost || (post.video.id && post.video.id !== post.id)) return;
		const reply = { id: post.id, user: post.author?.uniqueId, url: undefined, description: undefined };
		if (event.detail === 'media') {
			reply.url = post.video.playAddr;
			reply.description = post.desc;
		}
		card.dispatchEvent(new CustomEvent('ttdb:explore-post', { detail: JSON.stringify(reply) }));
		return;
	}
});
