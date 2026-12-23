import z, { email } from "zod";

export const loginschema = z.object({
    email: z.email('Please Enter a valid Email'),
    password: z.string()
})

export const otpSchema = z.object({
    email: z.email('Please Enter a valid Email'),
    otp: z.string('Please Enter valid OTP').regex(/^\d{4}/, 'Invalid OTP, Please Enter valid OTP')
})

export const registerSchema = loginschema.extend({
    name: z.string('Please Enter a valid string').min(3, "Please enter min at 3 chars").max(100, "Please enter max at 100 chars"),
    otp: z.string('Please Enter valid OTP').regex(/^\d{4}/, 'Invalid OTP, Please Enter valid OTP')
})