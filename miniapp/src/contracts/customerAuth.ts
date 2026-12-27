import type { components } from './generated/customerAuth.js';

type CustomerAuthSchemas = components['schemas'];

export type CustomerOrganization = CustomerAuthSchemas['CustomerOrganization'];
export type CustomerUser = CustomerAuthSchemas['CustomerUser'];
export type CustomerRegistrationRequest = CustomerAuthSchemas['RegistrationRequest'];
export type CustomerEmailRequest = CustomerAuthSchemas['EmailRequest'];
export type CustomerTokenRequest = CustomerAuthSchemas['TokenRequest'];
export type CustomerPasswordResetRequest = CustomerAuthSchemas['PasswordResetRequest'];
export type CustomerLoginRequest = CustomerAuthSchemas['LoginRequest'];
export type CustomerSessionResponse = CustomerAuthSchemas['SessionResponse'];
export type CustomerRegistrationResponse = CustomerAuthSchemas['RegistrationResponse'];
export type CustomerMessageResponse = CustomerAuthSchemas['MessageResponse'];
export type CustomerLogoutResponse = CustomerAuthSchemas['LogoutResponse'];
export type CustomerWorkspaceSwitchRequest = CustomerAuthSchemas['WorkspaceSwitchRequest'];
export type CustomerWorkspaceSwitchResponse = CustomerAuthSchemas['WorkspaceSwitchResponse'];
