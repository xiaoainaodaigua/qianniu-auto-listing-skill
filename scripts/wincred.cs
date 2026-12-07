using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security;

namespace QianniuSkill {
  public sealed class LoginCredential {
    public string Username { get; set; }
    public string Password { get; set; }
  }
  public static class Vault {
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
    private struct Credential {
      public uint Flags, Type;
      public string TargetName, Comment;
      public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
      public uint CredentialBlobSize;
      public IntPtr CredentialBlob;
      public uint Persist, AttributeCount;
      public IntPtr Attributes;
      public string TargetAlias, UserName;
    }
    [DllImport("advapi32.dll", EntryPoint="CredWriteW", CharSet=CharSet.Unicode, SetLastError=true)]
    [return:MarshalAs(UnmanagedType.Bool)] private static extern bool CredWrite(ref Credential c, uint flags);
    [DllImport("advapi32.dll", EntryPoint="CredReadW", CharSet=CharSet.Unicode, SetLastError=true)]
    [return:MarshalAs(UnmanagedType.Bool)] private static extern bool CredRead(string target, uint type, uint flags, out IntPtr c);
    [DllImport("advapi32.dll", EntryPoint="CredDeleteW", CharSet=CharSet.Unicode, SetLastError=true)]
    [return:MarshalAs(UnmanagedType.Bool)] private static extern bool CredDelete(string target, uint type, uint flags);
    [DllImport("advapi32.dll")] private static extern void CredFree(IntPtr c);
    private static void Validate(string target) {
      if (target==null || target.Length>100 ||
          !(target.StartsWith("QianniuSkill.Qianniu:",StringComparison.Ordinal) ||
            target.StartsWith("QianniuSkill.Erp321:",StringComparison.Ordinal) ||
            target.StartsWith("QianniuSkill.Test:",StringComparison.Ordinal)))
        throw new ArgumentException("Invalid credential target");
    }
    private static IntPtr Get(string target) {
      Validate(target); IntPtr p;
      if(CredRead(target,1,0,out p))return p;
      int code=Marshal.GetLastWin32Error(); if(code==1168)return IntPtr.Zero;
      throw new Win32Exception(code);
    }
    private static void Free(IntPtr p) {
      if(p==IntPtr.Zero)return;
      try {
        Credential c=(Credential)Marshal.PtrToStructure(p,typeof(Credential));
        if(c.CredentialBlob!=IntPtr.Zero && c.CredentialBlobSize<=2560)
          for(int i=0;i<(int)c.CredentialBlobSize;i++)Marshal.WriteByte(c.CredentialBlob,i,0);
      } finally { CredFree(p); }
    }
    public static bool Exists(string target) {
      IntPtr p=Get(target);try{return p!=IntPtr.Zero;}finally{Free(p);}
    }
    public static void Write(string target,string username,SecureString password) {
      Validate(target);
      if(String.IsNullOrWhiteSpace(username)||username.Length>512||password==null||password.Length<1||password.Length>1280)
        throw new ArgumentException("Invalid credential input");
      IntPtr blob=Marshal.SecureStringToCoTaskMemUnicode(password);
      try {
        Credential c=new Credential {Type=1,TargetName=target,UserName=username,
          CredentialBlob=blob,CredentialBlobSize=(uint)(password.Length*2),Persist=2,
          Comment="User-enrolled skill login; current Windows user on this PC"};
        if(!CredWrite(ref c,0))throw new Win32Exception(Marshal.GetLastWin32Error());
      } finally { Marshal.ZeroFreeCoTaskMemUnicode(blob); }
    }
    public static LoginCredential Read(string target) {
      IntPtr p=Get(target); if(p==IntPtr.Zero)return null;
      try {
        Credential c=(Credential)Marshal.PtrToStructure(p,typeof(Credential));
        if(c.CredentialBlobSize==0||c.CredentialBlobSize>2560||c.CredentialBlobSize%2!=0)
          throw new InvalidOperationException("Invalid credential format");
        return new LoginCredential {Username=c.UserName,Password=Marshal.PtrToStringUni(c.CredentialBlob,(int)c.CredentialBlobSize/2)};
      } finally { Free(p); }
    }
    // Only random, synthetic self-test records can be removed by this helper.
    public static void DeleteTest(string target) {
      if(target==null||!target.StartsWith("QianniuSkill.Test:",StringComparison.Ordinal))throw new ArgumentException("Not a test record");
      if(!CredDelete(target,1,0) && Marshal.GetLastWin32Error()!=1168)throw new Win32Exception(Marshal.GetLastWin32Error());
    }
  }
}
