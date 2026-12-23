import { Resend } from "resend";
import OTP from "../models/otpModel.js";

const resend = new Resend(process.env.RESEND_API_KEY);

export async function sendOtpService(email) {
  const otp = Math.floor(1000 + Math.random() * 9000).toString();

  // Upsert OTP (replace if it already exists)
  await OTP.findOneAndUpdate(
    { email },
    { otp, createdAt: new Date() },
    { upsert: true }
  );

  const html = `
    <div style="font-family:sans-serif;">
      <h2>Your OTP is: ${otp}</h2>
      <p>This OTP is valid for 10 minutes.</p>
    </div>
  `;

  const fromAddress =
    process.env.RESEND_FROM_EMAIL || "AetherVault <onboarding@resend.dev>";

  await resend.emails.send({
    from: fromAddress,
    to: email,
    subject: "AetherVault Verification OTP",
    html,
  });

  return { success: true, message: `OTP sent successfully on ${email}` };
}
