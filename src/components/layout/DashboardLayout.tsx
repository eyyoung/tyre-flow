"use client";

import React, { useState, useEffect, useMemo } from "react";
import {
  Layout,
  Menu,
  Dropdown,
  Avatar,
  Space,
  Button,
  theme,
  Drawer,
  Spin,
  Tag,
} from "antd";
import {
  DashboardOutlined,
  UserOutlined,
  ShopOutlined,
  CarOutlined,
  EnvironmentOutlined,
  FileTextOutlined,
  SettingOutlined,
  MenuFoldOutlined,
  MenuUnfoldOutlined,
  LogoutOutlined,
  GlobalOutlined,
  DownOutlined,
  SwapOutlined,
  ContainerOutlined,
  IdcardOutlined,
  LineChartOutlined,
  UnorderedListOutlined,
  ImportOutlined,
  ClearOutlined,
  CheckOutlined,
  TranslationOutlined,
  BankOutlined,
  RadarChartOutlined,
  BookOutlined,
} from "@ant-design/icons";
import { useTranslations } from "next-intl";
import { useRouter, usePathname } from "next/navigation";
import Link from "next/link";
import { locales, localeNames, type Locale } from "@/i18n/config";
import { useCollectionPoint } from "@/contexts/CollectionPointContext";
import { useAuth } from "@/contexts/AuthContext";
import { MENU, type Permission } from "@/lib/permissions";
import styles from "./DashboardLayout.module.css";

const { Header, Sider, Content } = Layout;

// 移动端断点
const MOBILE_BREAKPOINT = 768;

interface DashboardLayoutProps {
  children: React.ReactNode;
}

// 菜单项类型定义
interface MenuItem {
  key: string;
  icon?: React.ReactNode;
  label: React.ReactNode;
  permission?: Permission;
  children?: MenuItem[];
}

// 转换为 Ant Design Menu 兼容的类型
type AntMenuItem = Omit<MenuItem, 'children' | 'permission'> & {
  children?: AntMenuItem[];
};

export default function DashboardLayout({ children }: DashboardLayoutProps) {
  const t = useTranslations();
  const router = useRouter();
  const pathname = usePathname();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [isMobile, setIsMobile] = useState(false);
  const { token } = theme.useToken();
  const {
    collectionPoints,
    currentCollectionPoint,
    setCurrentCollectionPoint,
    loading: cpLoading,
    getTranslatedName,
  } = useCollectionPoint();
  const { user, can, loading: authLoading } = useAuth();

  // 检测是否为移动端
  useEffect(() => {
    const checkMobile = () => {
      setIsMobile(window.innerWidth < MOBILE_BREAKPOINT);
    };

    checkMobile();
    window.addEventListener("resize", checkMobile);
    return () => window.removeEventListener("resize", checkMobile);
  }, []);

  // 菜单点击时关闭移动端抽屉
  const handleMenuClick = () => {
    if (isMobile) {
      setMobileMenuOpen(false);
    }
  };

  // 获取当前 locale
  const pathParts = pathname.split("/");
  const currentLocale = pathParts[1] as Locale;
  const currentPath = "/" + pathParts.slice(2).join("/");

  // 菜单项配置（带权限控制）
  const allMenuItems: MenuItem[] = [
    {
      key: "/dashboard",
      icon: <DashboardOutlined />,
      permission: MENU.DASHBOARD,
      label: (
        <Link href={`/${currentLocale}/dashboard`}>{t("menu.dashboard")}</Link>
      ),
    },
    {
      key: "/dashboard/users",
      icon: <UserOutlined />,
      permission: MENU.USERS,
      label: (
        <Link href={`/${currentLocale}/dashboard/users`}>
          {t("menu.users")}
        </Link>
      ),
    },
    {
      key: "/dashboard/collection-points",
      icon: <EnvironmentOutlined />,
      permission: MENU.COLLECTION_POINTS,
      label: t("menu.collectionPoints"),
      children: [
        {
          key: "/dashboard/collection-points/list",
          icon: <UnorderedListOutlined />,
          permission: MENU.COLLECTION_POINTS,
          label: (
            <Link href={`/${currentLocale}/dashboard/collection-points`}>
              {t("menu.collectionPointList")}
            </Link>
          ),
        },
        {
          key: "/dashboard/collection-points/coverage",
          icon: <RadarChartOutlined />,
          permission: MENU.COLLECTION_POINTS,
          label: (
            <Link href={`/${currentLocale}/dashboard/collection-points/coverage`}>
              {t("menu.collectionPointCoverage")}
            </Link>
          ),
        },
      ],
    },
    {
      key: "/dashboard/stores",
      icon: <ShopOutlined />,
      permission: MENU.STORES,
      label: t("menu.stores"),
      children: [
        {
          key: "/dashboard/stores/list",
          icon: <UnorderedListOutlined />,
          permission: MENU.STORES,
          label: (
            <Link href={`/${currentLocale}/dashboard/stores`}>
              {t("menu.storeList")}
            </Link>
          ),
        },
        {
          key: "/dashboard/stores/import",
          icon: <ImportOutlined />,
          permission: MENU.STORES_IMPORT,
          label: (
            <Link href={`/${currentLocale}/dashboard/stores/import`}>
              {t("menu.storeImport")}
            </Link>
          ),
        },
        {
          key: "/dashboard/stores/cleanup",
          icon: <ClearOutlined />,
          permission: MENU.STORES_CLEANUP,
          label: (
            <Link href={`/${currentLocale}/dashboard/stores/cleanup`}>
              {t("menu.storeCleanup")}
            </Link>
          ),
        },
        {
          key: "/dashboard/stores/translate",
          icon: <TranslationOutlined />,
          permission: MENU.STORES_TRANSLATE,
          label: (
            <Link href={`/${currentLocale}/dashboard/stores/translate`}>
              {t("menu.storeTranslate")}
            </Link>
          ),
        },
      ],
    },
    {
      key: "/dashboard/vehicles",
      icon: <CarOutlined />,
      permission: MENU.VEHICLES,
      label: t("menu.vehicles"),
      children: [
        {
          key: "/dashboard/vehicles/list",
          icon: <UnorderedListOutlined />,
          permission: MENU.VEHICLES,
          label: (
            <Link href={`/${currentLocale}/dashboard/vehicles`}>
              {t("menu.vehicleList")}
            </Link>
          ),
        },
        {
          key: "/dashboard/vehicles/import",
          icon: <ImportOutlined />,
          permission: MENU.VEHICLES_IMPORT,
          label: (
            <Link href={`/${currentLocale}/dashboard/vehicles/import`}>
              {t("menu.vehicleImport")}
            </Link>
          ),
        },
        {
          key: "/dashboard/vehicles/translate",
          icon: <TranslationOutlined />,
          permission: MENU.VEHICLES_TRANSLATE,
          label: (
            <Link href={`/${currentLocale}/dashboard/vehicles/translate`}>
              {t("menu.vehicleTranslate")}
            </Link>
          ),
        },
      ],
    },
    {
      key: "/dashboard/factories",
      icon: <BankOutlined />,
      permission: MENU.FACTORIES,
      label: (
        <Link href={`/${currentLocale}/dashboard/factories`}>
          {t("menu.factories")}
        </Link>
      ),
    },
    {
      key: "/dashboard/ledgers",
      icon: <FileTextOutlined />,
      label: t("menu.ledgers"),
      children: [
        {
          key: "/dashboard/ledgers/collection",
          icon: <ContainerOutlined />,
          permission: MENU.LEDGERS_COLLECTION,
          label: (
            <Link href={`/${currentLocale}/dashboard/ledgers/collection`}>
              {t("menu.collectionLedger")}
            </Link>
          ),
        },
        {
          key: "/dashboard/ledgers/driver",
          icon: <IdcardOutlined />,
          permission: MENU.LEDGERS_DRIVER,
          label: (
            <Link href={`/${currentLocale}/dashboard/ledgers/driver`}>
              {t("menu.driverLedger")}
            </Link>
          ),
        },
        {
          key: "/dashboard/ledgers/driver-analysis",
          icon: <LineChartOutlined />,
          permission: MENU.LEDGERS_DRIVER_ANALYSIS,
          label: (
            <Link href={`/${currentLocale}/dashboard/ledgers/driver-analysis`}>
              {t("menu.driverAnalysis")}
            </Link>
          ),
        },
        {
          key: "/dashboard/ledgers/transfer",
          icon: <SwapOutlined />,
          permission: MENU.LEDGERS_TRANSFER,
          label: (
            <Link href={`/${currentLocale}/dashboard/ledgers/transfer`}>
              {t("menu.transferLedger")}
            </Link>
          ),
        },
      ],
    },
    {
      key: "/dashboard/guide",
      icon: <BookOutlined />,
      permission: MENU.STORES_IMPORT,
      label: (
        <Link href={`/${currentLocale}/dashboard/guide`}>
          {t("menu.operationGuide")}
        </Link>
      ),
    },
    {
      key: "/dashboard/settings",
      icon: <SettingOutlined />,
      permission: MENU.SETTINGS,
      label: (
        <Link href={`/${currentLocale}/dashboard/settings`}>
          {t("menu.settings")}
        </Link>
      ),
    },
  ];

  // 根据权限过滤菜单项
  const filterMenuItems = (items: MenuItem[]): MenuItem[] => {
    return items
      .filter((item) => {
        // 如果没有定义权限，则默认显示
        if (!item.permission) return true;
        return can(item.permission);
      })
      .map((item) => {
        if (item.children) {
          const filteredChildren = filterMenuItems(item.children);
          // 如果子菜单全部被过滤掉了，则不显示父菜单
          if (filteredChildren.length === 0) return null;
          return { ...item, children: filteredChildren };
        }
        return item;
      })
      .filter((item): item is MenuItem => item !== null);
  };

  // 过滤后的菜单项
  const menuItems = useMemo(
    () => filterMenuItems(allMenuItems),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [user?.role, currentLocale, t]
  );

  // 获取所有菜单项（包括子菜单）
  const getAllMenuKeys = () => {
    const keys: string[] = [];
    const extractKeys = (items: typeof menuItems) => {
      for (const item of items) {
        keys.push(item.key);
        if ("children" in item && item.children) {
          extractKeys(item.children as typeof menuItems);
        }
      }
    };
    extractKeys(menuItems);
    return keys;
  };

  // 获取当前选中的菜单项
  const getSelectedKey = () => {
    const allKeys = getAllMenuKeys();

    // 收集点列表页特殊处理：/dashboard/collection-points 映射到 /dashboard/collection-points/list
    if (currentPath === "/dashboard/collection-points") {
      return "/dashboard/collection-points/list";
    }

    // 门店列表页特殊处理：/dashboard/stores 映射到 /dashboard/stores/list
    if (currentPath === "/dashboard/stores") {
      return "/dashboard/stores/list";
    }

    // 车辆列表页特殊处理：/dashboard/vehicles 映射到 /dashboard/vehicles/list
    if (currentPath === "/dashboard/vehicles") {
      return "/dashboard/vehicles/list";
    }

    // 精确匹配优先
    if (allKeys.includes(currentPath)) {
      return currentPath;
    }

    // 按路径长度降序排列，找到最长的匹配前缀
    const sortedKeys = [...allKeys].sort((a, b) => b.length - a.length);
    const prefixMatch = sortedKeys.find((key) =>
      currentPath.startsWith(key + "/")
    );
    if (prefixMatch) return prefixMatch;

    // 默认返回 dashboard
    return "/dashboard";
  };

  // 获取应该展开的子菜单
  const getOpenKeys = () => {
    for (const item of menuItems) {
      if ("children" in item && item.children) {
        const childKeys = item.children.map((c) => c.key);
        if (
          childKeys.includes(currentPath) ||
          currentPath.startsWith(item.key + "/")
        ) {
          return [item.key];
        }
      }
    }
    return [];
  };

  // 语言切换
  const handleLocaleChange = (locale: string) => {
    const newPath = pathname.replace(`/${currentLocale}`, `/${locale}`);
    router.push(newPath);
  };

  // 登出
  const handleLogout = async () => {
    await fetch("/api/auth/logout", { method: "POST" });
    router.push(`/${currentLocale}/login`);
  };

  // 用户下拉菜单
  const userMenuItems = [
    {
      key: "profile",
      icon: <UserOutlined />,
      label: t("menu.profile"),
    },
    {
      type: "divider" as const,
    },
    {
      key: "logout",
      icon: <LogoutOutlined />,
      label: t("auth.logout"),
      onClick: handleLogout,
    },
  ];

  // 语言下拉菜单
  const langMenuItems = locales.map((locale) => ({
    key: locale,
    label: localeNames[locale],
    onClick: () => handleLocaleChange(locale),
  }));

  // 收集点切换菜单
  const cpMenuItems = collectionPoints.map((cp) => ({
    key: cp.id,
    label: (
      <Space>
        {getTranslatedName(cp)}
        {currentCollectionPoint?.id === cp.id && (
          <CheckOutlined style={{ color: token.colorPrimary }} />
        )}
      </Space>
    ),
    onClick: () => setCurrentCollectionPoint(cp),
  }));

  // 侧边栏菜单内容
  const siderContent = (
    <>
      <div className={styles.logo}>
        <svg viewBox="0 0 100 100" className={styles.logoIcon}>
          <circle
            cx="50"
            cy="50"
            r="45"
            fill="none"
            stroke="currentColor"
            strokeWidth="6"
          />
          <circle
            cx="50"
            cy="50"
            r="30"
            fill="none"
            stroke="currentColor"
            strokeWidth="4"
          />
          <circle
            cx="50"
            cy="50"
            r="15"
            fill="none"
            stroke="currentColor"
            strokeWidth="3"
          />
          <circle cx="50" cy="50" r="5" fill="currentColor" />
        </svg>
        {(!collapsed || isMobile) && (
          <span className={styles.logoText}>{t("common.appNameShort")}</span>
        )}
      </div>

      <Menu
        theme="dark"
        mode="inline"
        selectedKeys={[getSelectedKey()]}
        defaultOpenKeys={getOpenKeys()}
        items={menuItems as AntMenuItem[]}
        className={styles.menu}
        onClick={handleMenuClick}
      />
    </>
  );

  return (
    <Layout className={styles.layout}>
      {/* 桌面端侧边栏 */}
      {!isMobile && (
        <Sider
          trigger={null}
          collapsible
          collapsed={collapsed}
          className={styles.sider}
          width={240}
        >
          {siderContent}
        </Sider>
      )}

      {/* 移动端抽屉菜单 */}
      {isMobile && (
        <Drawer
          placement="left"
          open={mobileMenuOpen}
          onClose={() => setMobileMenuOpen(false)}
          width={280}
          styles={{
            body: { padding: 0, background: "#001529" },
            header: { display: "none" },
          }}
        >
          {siderContent}
        </Drawer>
      )}

      <Layout className={isMobile ? styles.mobileLayout : undefined}>
        <Header
          className={`${styles.header} ${isMobile ? styles.mobileHeader : ""}`}
          style={{ background: token.colorBgContainer }}
        >
          <Button
            type="text"
            icon={
              isMobile ? (
                <MenuUnfoldOutlined />
              ) : collapsed ? (
                <MenuUnfoldOutlined />
              ) : (
                <MenuFoldOutlined />
              )
            }
            onClick={() =>
              isMobile ? setMobileMenuOpen(true) : setCollapsed(!collapsed)
            }
            className={styles.trigger}
          />

          <div className={styles.headerRight}>
            {/* 收集点切换 */}
            <Dropdown
              menu={{ items: cpMenuItems }}
              placement="bottomRight"
              disabled={cpLoading || collectionPoints.length === 0}
            >
              <Button type="text" icon={<EnvironmentOutlined />}>
                {cpLoading ? (
                  <Spin size="small" />
                ) : (
                  <Space>
                    {!isMobile && (
                      <>
                        {getTranslatedName(currentCollectionPoint) || t("ledgers.collectionPoint")}
                        <DownOutlined style={{ fontSize: 10 }} />
                      </>
                    )}
                  </Space>
                )}
              </Button>
            </Dropdown>

            <Dropdown menu={{ items: langMenuItems }} placement="bottomRight">
              <Button type="text" icon={<GlobalOutlined />}>
                {!isMobile && (
                  <Space>
                    {localeNames[currentLocale]}
                    <DownOutlined style={{ fontSize: 10 }} />
                  </Space>
                )}
              </Button>
            </Dropdown>

            <Dropdown menu={{ items: userMenuItems }} placement="bottomRight">
              <Space className={styles.userInfo}>
                <Avatar size="small" icon={<UserOutlined />} />
                {!isMobile && (
                  <>
                    <span className={styles.userName}>
                      {authLoading ? (
                        <Spin size="small" />
                      ) : (
                        user?.name || user?.username || "User"
                      )}
                    </span>
                    {user?.role && (
                      <Tag
                        color={user.role === "ADMIN" ? "blue" : "green"}
                        style={{ marginLeft: 4, marginRight: 0 }}
                      >
                        {user.role === "ADMIN" ? t("users.roleAdmin") : t("users.roleUser")}
                      </Tag>
                    )}
                    <DownOutlined style={{ fontSize: 10 }} />
                  </>
                )}
              </Space>
            </Dropdown>
          </div>
        </Header>

        <Content
          className={`${styles.content} ${isMobile ? styles.mobileContent : ""}`}
        >
          {children}
        </Content>
      </Layout>
    </Layout>
  );
}
