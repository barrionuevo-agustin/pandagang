(fields, matchLimit, outputLimit) => {
    const data = Object.create(null);
    let remaining = outputLimit;

    for (const [name, { selector, attribute, many }] of fields) {
        const nodes = many ? document.querySelectorAll(selector) : [document.querySelector(selector)];
        if (nodes.length > matchLimit) {
            return { status: "too_many_matches" };
        }

        const values = [];
        for (const node of nodes) {
            let value = null;
            if (node !== null) {
                value = attribute === null ? (node.textContent ?? "").trim() : node.getAttribute(attribute);
            }
            // Bound accumulated strings before returning; Rust checks the encoded JSON size.
            remaining -= value?.length ?? 0;
            if (remaining < 0) {
                return { status: "too_large" };
            }
            values.push(value);
        }
        data[name] = many ? values : values[0];
    }

    const title = document.title;
    remaining -= title.length;
    const serializer = new XMLSerializer();
    let html = "";
    for (const node of document.childNodes) {
        const part = node.nodeType === Node.ELEMENT_NODE
            ? node.outerHTML
            : serializer.serializeToString(node);
        remaining -= part.length;
        if (remaining < 0) {
            return { status: "too_large" };
        }
        html += part;
    }
    return { status: "complete", title, html, data };
}
