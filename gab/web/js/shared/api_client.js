// GameAutomationBox (GAB) - PC 与移动端共享 HTTP JSON 请求客户端

export function extractApiErrorMessage(err, fallback = "请求失败") {
    const rawDetail = err?.detail ?? err?.error ?? err?.message;
    if (typeof rawDetail === "string" && rawDetail.trim()) {
        return rawDetail;
    }
    if (Array.isArray(rawDetail) && rawDetail.length > 0) {
        return rawDetail
            .map((item) => (typeof item === "string" ? item : item?.msg || JSON.stringify(item)))
            .join("; ");
    }
    if (rawDetail && typeof rawDetail === "object") {
        return rawDetail.msg || rawDetail.message || JSON.stringify(rawDetail);
    }
    return fallback;
}

export async function requestJson(url, options = {}) {
    const {
        method = "GET",
        body = null,
        token = "",
        credentials = "same-origin",
        onUnauthorized = null,
        fallbackError = "请求失败",
    } = options;

    const headers = { "Content-Type": "application/json" };
    if (token) {
        headers["X-GAB-Token"] = token;
    }
    const fetchOpts = { method, headers, credentials };
    if (body !== null) {
        fetchOpts.body = JSON.stringify(body);
    }

    const resp = await fetch(url, fetchOpts);
    if (resp.status === 401) {
        if (typeof onUnauthorized === "function") {
            onUnauthorized();
        }
        throw new Error("需要访问口令认证");
    }
    if (!resp.ok) {
        const err = await resp.json().catch(() => ({ detail: resp.statusText }));
        throw new Error(extractApiErrorMessage(err, fallbackError));
    }
    return await resp.json();
}

export function buildKillProcessPayload({
    pid,
    name = "",
    adbAddress = "",
    androidPackage = "",
    emuDir = "",
} = {}) {
    if (adbAddress && androidPackage) {
        return {
            pid,
            name,
            adb_address: adbAddress,
            android_package: androidPackage,
            emu_dir: emuDir,
        };
    }
    return { pid, name };
}
