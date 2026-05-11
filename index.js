import express from "express";
import dotenv from "dotenv";
import { google } from "googleapis";
import { GoogleGenAI } from "@google/genai";

dotenv.config();

const app = express();

app.use(express.json());

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
});

const auth = new google.auth.JWT({
  email: process.env.GOOGLE_CLIENT_EMAIL,
  key: process.env.GOOGLE_PRIVATE_KEY?.replace(/\\n/g, "\n"),
  scopes: ["https://www.googleapis.com/auth/spreadsheets"],
});

const sheets = google.sheets({
  version: "v4",
  auth,
});

const SHEET_ID = process.env.GOOGLE_SHEET_ID;

const BALANCE_SHEET = "Balances";
const LEDGER_SHEET = "Ledger";

app.get("/", (req, res) => {
  res.send("Payment Bot Running 🚀");
});

app.post("/message", async (req, res) => {
  try {
    const userMessage = req.body.message;

    const parsed = await parseMessage(userMessage);

    if (parsed.action === "unclear") {
      return res.json({
        reply: parsed.reply,
      });
    }

    if (parsed.action === "check_balance") {
      const balance = await checkBalance(parsed.company);

      return res.json({
        reply: balance,
      });
    }

    if (parsed.action === "show_pending") {
      const pending = await showPending();

      return res.json({
        reply: pending,
      });
    }

    if (parsed.action === "add_or_update_payment") {
      const result = await addOrUpdate(parsed);

      return res.json({
        reply: result,
      });
    }

    return res.json({
      reply: "Samajh nahi aaya brotha 😅",
    });
  } catch (err) {
    console.error("FULL ERROR:", err);

    return res.json({
      reply: "Error aa gaya brotha",
      error: err.message,
    });
  }
});

async function parseMessage(text) {
  const prompt = `
You are a smart Indian payment assistant.

Understand Hindi, Hinglish, and English.

Convert the user's message into JSON.

Actions:
1. add_or_update_payment
2. check_balance
3. show_pending
4. unclear

Rules:
Rules:
- If user asks "kitna bacha hai", "kitna baaki hai", "payment bacha", "balance bata", "due bata", "remaining", "outstanding" for one company => check_balance
- If user asks all pending, pending list, sabka due, all outstanding => show_pending
- If user mentions payment received => add_or_update_payment
- If information missing => unclear
- Understand incomplete Hinglish sentences

Return ONLY valid JSON.

User message:
"${text}"

Format:
{
  "action": "",
  "company": "",
  "total_amount": null,
  "paid_amount": null,
  "remaining_amount": null,
  "payment_mode": "unknown",
  "notes": "",
  "reply": ""
}
`;

  const response = await ai.models.generateContent({
    model: "gemini-2.5-flash",
    contents: prompt,
  });

  let raw = response.text.trim();

  raw = raw.replace(/```json/g, "");
  raw = raw.replace(/```/g, "");

  return JSON.parse(raw);
}

async function getBalanceRows() {
  const result = await sheets.spreadsheets.values.get({
    spreadsheetId: SHEET_ID,
    range: `${BALANCE_SHEET}!A:F`,
  });

  return result.data.values || [];
}

async function addOrUpdate(data) {
  const rows = await getBalanceRows();

  const company = data.company.toLowerCase().trim();

  let found = -1;

  for (let i = 1; i < rows.length; i++) {
    const rowCompany = (rows[i][0] || "")
      .toLowerCase()
      .trim();

    if (
      rowCompany.includes(company) ||
      company.includes(rowCompany)
    ) {
      found = i;
      break;
    }
  }

  const today = new Date().toLocaleString("en-IN", {
  timeZone: "Asia/Kolkata",
});

  // =========================
  // ALWAYS ADD TO LEDGER
  // =========================

  await sheets.spreadsheets.values.append({
    spreadsheetId: SHEET_ID,
    range: `${LEDGER_SHEET}!A:F`,
    valueInputOption: "USER_ENTERED",
    requestBody: {
      values: [[
        today,
        data.company,
        Number(data.paid_amount || 0),
        data.payment_mode || "unknown",
        Number(data.total_amount || 0),
        data.notes || "",
      ]],
    },
  });

  // =========================
  // NEW COMPANY
  // =========================

  if (found === -1) {
    const total = Number(data.total_amount || 0);

    const paid = Number(data.paid_amount || 0);

    const remaining =
      data.remaining_amount !== null
        ? Number(data.remaining_amount)
        : total - paid;

    await sheets.spreadsheets.values.append({
      spreadsheetId: SHEET_ID,
      range: `${BALANCE_SHEET}!A:F`,
      valueInputOption: "USER_ENTERED",
      requestBody: {
        values: [[
          data.company,
          total,
          paid,
          remaining,
          data.payment_mode || "unknown",
          today,
        ]],
      },
    });

    return `
Added Successfully ✅

${data.company}

Total: ₹${total}
Paid: ₹${paid}
Remaining: ₹${remaining}
`;
  }

  // =========================
  // UPDATE EXISTING
  // =========================

  const row = rows[found];

  const oldTotal = Number(row[1] || 0);

  const oldPaid = Number(row[2] || 0);

  const newTotal =
    data.total_amount !== null
      ? Number(data.total_amount)
      : oldTotal;

  const newPaid =
    oldPaid + Number(data.paid_amount || 0);

  const newRemaining =
    newTotal - newPaid;

  const rowNumber = found + 1;

  await sheets.spreadsheets.values.update({
    spreadsheetId: SHEET_ID,
    range: `${BALANCE_SHEET}!A${rowNumber}:F${rowNumber}`,
    valueInputOption: "USER_ENTERED",
    requestBody: {
      values: [[
        row[0],
        newTotal,
        newPaid,
        newRemaining,
        data.payment_mode || row[4],
        today,
      ]],
    },
  });

  return `
Updated Successfully ✅

${row[0]}

Total: ₹${newTotal}
Paid: ₹${newPaid}
Remaining: ₹${newRemaining}
`;
}

async function checkBalance(companyName) {
  const rows = await getBalanceRows();

  const company =
    companyName.toLowerCase().trim();

  for (let i = 1; i < rows.length; i++) {
    const rowCompany = (rows[i][0] || "")
      .toLowerCase()
      .trim();

    if (
      rowCompany.includes(company) ||
      company.includes(rowCompany)
    ) {
      return `
${rows[i][0]}

Total: ₹${rows[i][1]}
Paid: ₹${rows[i][2]}
Remaining: ₹${rows[i][3]}
`;
    }
  }

  return `No company found for ${companyName}`;
}

async function showPending() {
  const rows = await getBalanceRows();

  let output = "Pending Payments 💰\n\n";

  for (let i = 1; i < rows.length; i++) {
    const remaining = Number(rows[i][3] || 0);

    if (remaining > 0) {
      output += `${rows[i][0]} → ₹${remaining}\n`;
    }
  }

  return output;
}

app.listen(process.env.PORT, () => {
  console.log(
    `Server running on port ${process.env.PORT}`
  );
});