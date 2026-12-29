export function graphIcon() {
    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    icon.setAttribute('viewBox', '0 0 20 20');
    icon.setAttribute('aria-hidden', 'true');
    icon.innerHTML =
        '<path d="M3 16C13 16 7 4 17 4M3 16V9M17 4v7" fill="none" stroke="currentColor" stroke-width="1.5"/><path fill="currentColor" d="M1 14h4v4H1zM15 2h4v4h-4zM2 7h2v2H2zM16 11h2v2h-2z"/>';
    return icon;
}
