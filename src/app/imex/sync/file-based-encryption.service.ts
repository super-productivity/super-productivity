import { Injectable } from '@angular/core';

/** The file providers don't work with field sync yet. */
@Injectable({ providedIn: 'root' })
export class FileBasedEncryptionService {
  async enableEncryption(_password: string): Promise<void> {
    throw new Error('Files are not supported yet');
  }
  changePassword = this.enableEncryption;
  async disableEncryption(): Promise<void> {
    throw new Error('Files are not supported yet');
  }
}
