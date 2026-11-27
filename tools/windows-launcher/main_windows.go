package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"os"
	"os/signal"
	"syscall"
	"unsafe"
)

const (
	instanceName     = "Local\\LabStoich.Windows.Offline.V1"
	exclusiveAddrUse = -5    // Winsock SO_EXCLUSIVEADDRUSE
	loadFromSystem32 = 0x800 // LOAD_LIBRARY_SEARCH_SYSTEM32
	showNormal       = 1
)

var kernel = syscall.NewLazyDLL("kernel32.dll")

func openBrowser(url string) error {
	name, err := syscall.UTF16PtrFromString("shell32.dll")
	if err != nil {
		return err
	}
	library, _, loadErr := kernel.NewProc("LoadLibraryExW").Call(uintptr(unsafe.Pointer(name)), 0, loadFromSystem32)
	if library == 0 {
		return loadErr
	}
	defer syscall.FreeLibrary(syscall.Handle(library))
	proc, err := syscall.GetProcAddress(syscall.Handle(library), "ShellExecuteW")
	if err != nil {
		return err
	}
	verb, _ := syscall.UTF16PtrFromString("open")
	address, err := syscall.UTF16PtrFromString(url)
	if err != nil {
		return err
	}
	result, _, _ := syscall.SyscallN(proc, 0, uintptr(unsafe.Pointer(verb)), uintptr(unsafe.Pointer(address)), 0, 0, showNormal)
	if result <= 32 {
		return fmt.Errorf("ShellExecuteW 返回 %d", result)
	}
	return nil
}

func instance() (syscall.Handle, bool, error) {
	name, _ := syscall.UTF16PtrFromString(instanceName)
	handle, _, err := kernel.NewProc("CreateMutexW").Call(0, 0, uintptr(unsafe.Pointer(name)))
	if handle == 0 {
		return 0, false, err
	}
	return syscall.Handle(handle), errors.Is(err, syscall.ERROR_ALREADY_EXISTS), nil
}

func exclusiveSocket(_ string, _ string, c syscall.RawConn) error {
	var sockErr error
	if err := c.Control(func(fd uintptr) {
		sockErr = syscall.SetsockoptInt(syscall.Handle(fd), syscall.SOL_SOCKET, exclusiveAddrUse, 1)
	}); err != nil {
		return err
	}
	return sockErr
}

func run(ctx context.Context, noBrowser bool, output io.Writer, launch func(string) error) error {
	site, err := loadSite()
	if err != nil {
		return err
	}
	openPage := func(url string) {
		if !noBrowser {
			if err := launch(url); err != nil {
				fmt.Fprintf(output, "无法打开默认浏览器（%v）。请手动访问 %s\n", err, url)
			}
		}
	}
	handle, exists, err := instance()
	if err != nil {
		return fmt.Errorf("无法检查运行实例：%w", err)
	}
	defer syscall.CloseHandle(handle)
	if exists {
		if !siblingReady(ctx, site.stamp) {
			return errors.New("另一个 LabStoich 正在启动、关闭或使用不同的构建。请关闭它后重试。")
		}
		fmt.Fprintf(output, "LabStoich 已在运行：%s\n", origin)
		openPage(origin)
		return nil
	}
	config := net.ListenConfig{Control: exclusiveSocket}
	listener, err := config.Listen(ctx, "tcp4", authority)
	if err != nil {
		return fmt.Errorf("无法监听 %s。端口可能被占用，请自行关闭占用程序后重试：%w", origin, err)
	}
	defer listener.Close()
	fmt.Fprintf(output, "LabStoich 已就绪：%s\n退出请按 Ctrl+C 或关闭此窗口。\n", origin)
	return serve(ctx, listener, site, openPage)
}

func main() {
	noBrowser := flag.Bool("no-browser", false, "仅启动本地服务")
	flag.Parse()
	if flag.NArg() != 0 {
		flag.Usage()
		os.Exit(2)
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx, *noBrowser, os.Stdout, openBrowser); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
