pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

let pdfDoc = null;
let currentPage = 1;
let records = [];
let metaData = {};
let isProcessing = false;

const $ = id => document.getElementById(id);
const dropArea = $('dropArea');
const previewArea = $('previewArea');

// Toast & Loading
function toast(msg, isErr) {
    const t = $('toast');
    t.textContent = msg;
    t.className = 'toast show' + (isErr ? ' err' : '');
    setTimeout(() => t.classList.remove('show'), 3000);
}
function showLoading(sub, pct) {
    $('loadingOverlay').classList.add('active');
    if (sub) $('loadingSub').textContent = sub;
    if (pct !== undefined) {
        const v = Math.min(100, Math.max(0, pct));
        $('progressFill').style.width = v + '%';
        $('percentDisplay').textContent = Math.round(v) + '%';
    }
}
function hideLoading() { $('loadingOverlay').classList.remove('active'); }

// File Handling
const dropzone = $('dropzone');
const fileInput = $('fileInput');

['dragover', 'dragenter'].forEach(evt => dropzone.addEventListener(evt, e => { e.preventDefault(); dropzone.classList.add('drag'); }));
['dragleave', 'drop'].forEach(evt => dropzone.addEventListener(evt, e => { e.preventDefault(); dropzone.classList.remove('drag'); }));

dropzone.addEventListener('drop', e => { if (e.dataTransfer.files[0]) handleFile(e.dataTransfer.files[0]); });
fileInput.addEventListener('change', e => { if (e.target.files[0]) handleFile(e.target.files[0]); });
$('replaceBtn').addEventListener('click', () => fileInput.click());

async function handleFile(file) {
    if (isProcessing || !file.name.toLowerCase().endsWith('.pdf')) {
        toast('Please choose a PDF file.', true);
        return;
    }
    $('fileName').textContent = file.name;

    const reader = new FileReader();
    reader.onload = async (e) => {
        try {
            isProcessing = true;
            showLoading('Loading PDF…', 5);
            pdfDoc = await pdfjsLib.getDocument({ data: new Uint8Array(e.target.result) }).promise;

            // Show Preview
            dropArea.style.display = 'none';
            previewArea.style.display = 'block';

            await renderPage(1);
            await extractAll();
        } catch (err) {
            console.error(err);
            toast('Error reading PDF.', true);
        } finally {
            isProcessing = false;
            hideLoading();
        }
    };
    reader.readAsArrayBuffer(file);
}

async function renderPage(num) {
    const page = await pdfDoc.getPage(num);
    const viewport = page.getViewport({ scale: 1.1 });
    const canvas = $('pdfCanvas');
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
    $('pageInfo').textContent = `Page ${num} / ${pdfDoc.numPages}`;
}

$('prevPage').addEventListener('click', () => { if (currentPage > 1) renderPage(--currentPage); });
$('nextPage').addEventListener('click', () => { if (currentPage < pdfDoc.numPages) renderPage(++currentPage); });

// Extraction Logic
const SUFFIXES = new Set(['JR', 'SR', 'II', 'III', 'IV', 'V', '2ND', '3RD']);
function splitName(rest) {
    const tokens = rest.trim().split(/\s+/).filter(Boolean);
    let suffix = '';
    if (tokens.length > 1 && SUFFIXES.has(tokens[tokens.length - 1].toUpperCase().replace(/\.$/, ''))) {
        suffix = tokens.pop();
    }
    const first = tokens.shift() || '';
    const middle = tokens.join(' ');
    return { first, middle, suffix };
}

const ROW_RE = /^(\d{1,4})\s+([A-Za-z0-9\-]{4,})\s+([A-Z][A-Za-z.\-'\u00d1\u00f1 ]*?),\s*([A-Za-z.\-'\u00d1\u00f1]+(?:\s+[A-Za-z.\-'\u00d1\u00f1]+)*)\s+(Member|Dependent)\s+(\d{1,2}\/\d{1,2}\/\d{2,4})\s+(\d{1,2}\/\d{1,2}\/\d{2,4})/;

const PATTERNS = {
    region: /PhilHealth Regional Office\s*:\s*(.+?)(?=\s+(Accreditation|$))/i,
    pin: /Accreditation\s*Number\s*:\s*([A-Za-z0-9\-]+)/i,
    hciName: /Health Care Institution \(HCI\) Name\s*:\s*(.+?)(?=\s+(SAP|$))/i,
    sap: /SAP\s*Number\s*:\s*([A-Za-z0-9\-]+)/i,
    hciAddress: /Health Care Institution \(HCI\) Address\s*:\s*(.+?)(?=\s+(No\.|$))/i,
    registrants: /No\. of registrants with 1st patient encounter\s*:\s*(\d+)/i,
    coverage: /Applicable Coverage\s*:\s*(.+)/i
};

async function buildPageLines(page) {
    const content = await page.getTextContent();
    const items = content.items.filter(it => it.str && it.str.trim() !== '');
    const groups = [];
    items.forEach(it => {
        const y = it.transform[5];
        const x = it.transform[4];
        let g = groups.find(g => Math.abs(g.y - y) < 3);
        if (!g) { g = { y, parts: [] }; groups.push(g); }
        g.parts.push({ x, str: it.str });
    });
    groups.sort((a, b) => b.y - a.y);
    return groups.map(g => {
        g.parts.sort((a, b) => a.x - b.x);
        let line = '';
        let lastX = null;
        g.parts.forEach(p => {
            if (lastX !== null && (p.x - lastX > 2 || !/[\s]$/.test(line))) line += ' ';
            line += p.str;
            lastX = p.x + (p.str.length * 4);
        });
        return line.replace(/\s+/g, ' ').trim();
    });
}

async function extractAll() {
    records = [];
    metaData = {};
    const totalPages = pdfDoc.numPages;

    for (let i = 1; i <= totalPages; i++) {
        showLoading(`Scanning page ${i}/${totalPages}...`, 20 + (i / totalPages) * 40);
        const page = await pdfDoc.getPage(i);
        const lines = await buildPageLines(page);
        lines.forEach(line => {
            for (const [key, re] of Object.entries(PATTERNS)) {
                const m = line.match(re);
                if (m && m[1]) metaData[key] = m[1].trim();
            }
        });
    }

    for (let i = 1; i <= totalPages; i++) {
        showLoading(`Extracting records page ${i}/${totalPages}...`, 60 + (i / totalPages) * 35);
        const page = await pdfDoc.getPage(i);
        const lines = await buildPageLines(page);
        lines.forEach(line => {
            const m = line.match(ROW_RE);
            if (m) {
                const [, no, pin, last, rest, memberType, regDate, encDate] = m;
                const { first, middle, suffix } = splitName(rest);
                records.push({ no, pin, first, middle, last: last.trim(), suffix, memberType, regDate, encDate });
            }
        });
    }

    renderMeta();
    updateStatus();

    if (records.length === 0) {
        setStamp('warn', 'No records found', 'Check PDF layout.');
    } else {
        setStamp('ok', `Parsed ${records.length} records`, 'Ready to export.');
        $('exportBtn').style.display = 'inline-flex';
    }
    hideLoading();
}

function renderMeta() {
    const fieldMap = [
        { key: 'coverage', label: 'Applicable Coverage' },
        { key: 'region', label: 'PhilHealth Regional Office' },
        { key: 'pin', label: 'Accreditation Number' },
        { key: 'hciName', label: 'Health Care Institution (HCI) Name' },
        { key: 'hciAddress', label: 'Health Care Institution (HCI) Address' },
        { key: 'sap', label: 'SAP Number' },
        { key: 'registrants', label: 'No. of registrants with 1st patient encounter' }
    ];

    const html = fieldMap.filter(f => metaData[f.key])
        .map(f => `<div class="item"><span class="label">${f.label}</span><span class="value">${metaData[f.key]}</span></div>`).join('');
    $('metaBox').innerHTML = html;
    $('metaBox').style.display = html ? 'grid' : 'none';
}

function setStamp(kind, main, sub) {
    $('stampRow').style.display = 'flex';
    $('stamp').classList.toggle('warn', kind === 'warn');
    $('stampText').textContent = main;
    $('statusText').textContent = sub || '';
}

function updateStatus() {
    $('recordCount').textContent = records.length ? `${records.length} records loaded` : 'No records loaded';
}

// Export
$('exportBtn').addEventListener('click', () => {
    if (!records.length) return toast('No records to export.', true);
    try {
        const dataRows = records.map(r => ({
            'No.': r.no,
            'PIN': r.pin,
            'First Name': r.first,
            'Middle Name': r.middle,
            'Last Name': r.last,
            'Suffix': r.suffix,
            'Member Type': r.memberType,
            'Date of Registration': r.regDate,
            'Date of 1st Patient Encounter': r.encDate
        }));

        const wb = XLSX.utils.book_new();
        const headerData = [
            ['PHILHEALTH REGISTRY SUMMARY'],
            [],
            ['Applicable Coverage', metaData.coverage || ''],
            ['PhilHealth Regional Office', metaData.region || ''],
            ['Health Care Institution (HCI) Name', metaData.hciName || ''],
            ['Health Care Institution (HCI) Address', metaData.hciAddress || ''],
            ['Accreditation Number', metaData.pin || ''],
            ['SAP Number', metaData.sap || ''],
            ['No. of registrants with 1st patient encounter', metaData.registrants || ''],
            [],
            ['Generated on:', new Date().toLocaleString()]
        ];

        const wsHeader = XLSX.utils.aoa_to_sheet(headerData);
        wsHeader['!cols'] = [{ wch: 45 }, { wch: 55 }];
        XLSX.utils.book_append_sheet(wb, wsHeader, 'Header');

        const wsData = XLSX.utils.json_to_sheet(dataRows);
        wsData['!cols'] = [{ wch: 6 }, { wch: 14 }, { wch: 18 }, { wch: 18 }, { wch: 18 }, { wch: 8 }, { wch: 14 }, { wch: 16 }, { wch: 22 }];
        XLSX.utils.book_append_sheet(wb, wsData, 'Members');

        const coverage = (metaData.coverage || 'UNKNOWN').replace(/[^A-Za-z0-9 ]/g, '').trim().toUpperCase();
        const accred = metaData.pin || 'UNKNOWN';
        const day = String(new Date().getDate()).padStart(2, '0');
        const month = String(new Date().getMonth() + 1).padStart(2, '0');
        const year = new Date().getFullYear();
        const fileName = `${coverage} - ${accred} - ${day}${month}${year}.xlsx`;

        XLSX.writeFile(wb, fileName);
        toast('Excel exported successfully!');
    } catch (e) {
        console.error(e);
        toast('Export failed.', true);
    }
});